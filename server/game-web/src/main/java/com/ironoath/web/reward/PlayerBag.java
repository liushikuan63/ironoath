package com.ironoath.web.reward;

import com.ironoath.config.ConfigRegistry;
import com.ironoath.config.cfg.ItemCfg;
import com.ironoath.core.bag.Inventory;
import com.ironoath.core.bag.InventoryRepository;
import com.ironoath.core.reward.RewardPorts;

/**
 * 职责：把 {@link RewardPorts.Bag} 端口适配到真实背包（Inventory + InventoryRepository）。
 * 依赖：game-core 的背包聚合与仓储、game-config（读堆叠上限）。
 *
 * <p>堆叠上限每次从配置读取而不是缓存在背包里：item 表热更后，
 * 缓存的上限会与配置分叉，玩家就会看到「明明写着能堆 999 个却只能堆 100 个」。
 *
 * <p>容量上限与堆叠上限是两件事，都要校验：
 * <ul>
 *   <li>堆叠上限管「一种道具最多几个」——防止单一道具无限囤积</li>
 *   <li>容量上限管「几种道具」——这是付费扩容点（B04 开放问题 1 的答案：做上限）</li>
 * </ul>
 */
public final class PlayerBag implements RewardPorts.Bag {

    private final InventoryRepository inventories;
    private final ConfigRegistry configs;

    public PlayerBag(InventoryRepository inventories, ConfigRegistry configs) {
        if (inventories == null || configs == null) {
            throw new IllegalArgumentException("InventoryRepository 与 ConfigRegistry 都不得为 null");
        }
        this.inventories = inventories;
        this.configs = configs;
    }


    @Override public Inventory.MailBagClaim grantMailBagOnce(String playerId,java.util.List<com.ironoath.core.reward.FrozenMailReward> items,
            com.ironoath.core.reward.RewardContext ctx,long now) {
        if(ctx==null||!ctx.durableMailAttachments())throw new IllegalArgumentException("邮件计划身份无效");
        return grantFrozenBagOnce(playerId,items,ctx,now);
    }
    @Override public Inventory.MailBagClaim grantBattlePassBagOnce(String playerId,java.util.List<com.ironoath.core.reward.FrozenMailReward> items,
            com.ironoath.core.reward.RewardContext ctx,long now) {
        if(ctx==null||!ctx.durableBattlePass())throw new IllegalArgumentException("战令计划身份无效");
        return grantFrozenBagOnce(playerId,items,ctx,now);
    }
    @Override public Inventory.MailBagClaim grantPaidBagOnce(String playerId, java.util.List<com.ironoath.core.reward.FrozenMailReward> items,
            com.ironoath.core.reward.RewardContext ctx, long now) {
        if (ctx == null || !ctx.durablePaid()) throw new IllegalArgumentException("付费计划身份无效");
        return grantFrozenBagOnce(playerId, items, ctx, now);
    }
    private Inventory.MailBagClaim grantFrozenBagOnce(String playerId,java.util.List<com.ironoath.core.reward.FrozenMailReward> items,
            com.ironoath.core.reward.RewardContext ctx,long now) {
        var classification=new java.util.LinkedHashMap<String,Boolean>();
        for(var item:items) {
            Boolean prior=classification.putIfAbsent(item.reward().id(),item.equipment());
            if(prior!=null&&prior!=item.equipment())throw new IllegalArgumentException("同一附件ID的冻结分类冲突");
        }
        // The first read is hinted too: unpersisted legacy migration must not reinterpret an accepted promise.
        if(inventories.findByPlayerIdForFrozenReward(playerId,classification).isEmpty())
            inventories.insertIfAbsent(playerId,Inventory.empty((int)configs.longParam("BAG_INITIAL_CAPACITY")));
        long version=inventories.versionOf(playerId);
        var inventory=inventories.findByPlayerIdForFrozenReward(playerId,classification).orElseThrow();
        boolean existed=inventory.itemClaims().containsKey(ctx.frozenItemKey())||inventory.equipmentClaims().containsKey(ctx.frozenEquipmentKey());
        var accepted = ctx.durablePaid() ? inventory.claimPaidBagOnce(items, ctx, now)
                : ctx.durableBattlePass() ? inventory.claimBattlePassBagOnce(items, ctx, now)
                : inventory.claimMailBagOnce(items, ctx, now);
        if(!existed)inventories.save(playerId,inventory,version);return accepted;
    }
    @Override public void completeEquipmentOverflow(String playerId,String key,String mailId) {
        long version=inventories.versionOf(playerId);
        var inventory=loadOrCreate(playerId);var receipt=inventory.equipmentClaims().get(key);
        if(receipt==null)throw new IllegalStateException("装备收据不存在");
        if(mailId.equals(receipt.overflowMailId()))return;
        inventory.completeEquipmentOverflow(key,mailId);inventories.save(playerId,inventory,version);
    }

    @Override public ItemGrant grantItemsOnce(String playerId,java.util.Map<String,Long> items,com.ironoath.core.reward.RewardContext ctx,long now) {
        if(ctx==null||!ctx.durableItems()||!ctx.overflowToMail()||ctx.sourceRef().isBlank())throw new IllegalArgumentException("材料持久领取来源无效");
        Inventory inventory=loadOrCreate(playerId);long version=inventories.versionOf(playerId);
        String otherAttachmentKey=ctx.traceId().startsWith("mail_item:")?"mail_items:"+ctx.traceId().substring("mail_item:".length())
                :ctx.traceId().startsWith("mail_items:")?"mail_item:"+ctx.traceId().substring("mail_items:".length()):null;
        if(otherAttachmentKey!=null&&inventory.itemClaims().containsKey(otherAttachmentKey))throw new IllegalStateException("邮件附件存在另一格式的回执，拒绝重复发放");
        boolean existed=inventory.itemClaims().containsKey(ctx.traceId());
        if(existed)return new ItemGrant(inventory.claimItemsOnce(items,java.util.Map.of(),ctx,now),java.util.Map.of());
        var limits=new java.util.LinkedHashMap<String,Long>();
        for(String id:items.keySet()){if(isInstanced(id))throw new IllegalArgumentException("材料稳定领取只接受堆叠道具");limits.put(id,stackMaxOf(id));}
        var receipt=inventory.claimItemsOnce(items,limits,ctx,now);
        inventories.save(playerId,inventory,version);
        return new ItemGrant(receipt,receipt.credited());
    }
    @Override public ItemGrant grantQuestItemsOnce(String playerId, java.util.Map<String,Long> items,
            java.util.Map<String,Long> stackMax, com.ironoath.core.reward.RewardContext ctx, long now) {
        if (ctx == null || !"quest_item".equals(ctx.source()) || !ctx.overflowToMail()
                || ctx.sourceRef().isBlank() || !stackMax.keySet().equals(items.keySet()))
            throw new IllegalArgumentException("任务材料必须有冻结限制和稳定业务键");
        var inventory = loadOrCreate(playerId);
        long version = inventories.versionOf(playerId);
        boolean existed = inventory.itemClaims().containsKey(ctx.traceId());
        var receipt = inventory.claimItemsOnce(items, stackMax, ctx, now);
        if (!existed) inventories.save(playerId, inventory, version);
        return new ItemGrant(receipt, existed ? java.util.Map.of() : receipt.credited());
    }

    @Override public void completeItemOverflow(String playerId,String key,String mailId) {
        long version=inventories.versionOf(playerId);
        var inventory=loadOrCreate(playerId);var receipt=inventory.itemClaims().get(key);
        if(receipt==null)throw new IllegalStateException("材料回执不存在");
        if(mailId.equals(receipt.overflowMailId()))return;
        inventory.completeItemOverflow(key,mailId);inventories.save(playerId,inventory,version);
    }
    @Override public java.util.List<com.ironoath.core.bag.ItemClaimReceipt> pendingItemClaims(String playerId) {
        return inventories.findByPlayerId(playerId).map(i->i.itemClaims().values().stream().filter(com.ironoath.core.bag.ItemClaimReceipt::pendingOverflow).toList()).orElse(java.util.List.of());
    }

    @Override public boolean hasItemClaim(String playerId, String businessKey) {
        return inventories.findByPlayerId(playerId).map(i -> i.itemClaims().containsKey(businessKey)).orElse(false);
    }

    @Override
    public long add(String playerId, String itemId, long count) {
        if (count <= 0L) {
            throw new IllegalArgumentException("入包数量必须为正，itemId=" + itemId + ", count=" + count);
        }
        Inventory bag = loadOrCreate(playerId);
        long version = inventories.versionOf(playerId);

        if (isInstanced(itemId)) {
            // 装备按件铸实例（B20 §五⑤）。**分流写在这里而不是各发放点**：
            // 发奖器、商店、邮件附件三条链都只说"给这个玩家 itemId × n"，
            // 分流若放在调用方就会有三份"什么算装备"的判定，漏一处就是装备又回到数量模型
            long room = Math.max(0L, bag.capacityMax() - bag.capacityUsed());
            int mint = (int) Math.min(count, room);
            if (mint <= 0) {
                return 0L;   // 格子已满，全部溢出 → 发放器转邮件
            }
            bag.mintEquips(itemId, mint);
            inventories.save(playerId, bag, version);
            return mint;
        }

        // 新道具要先检查格子：容量已满时不能再开新格子，否则「背包满了」这个约束形同虚设
        boolean isNewSlot = bag.countOf(itemId) == 0L;
        if (isNewSlot && bag.capacityUsed() >= bag.capacityMax()) {
            return 0L;   // 格子已满，全部溢出 → 发放器转邮件
        }

        long actual = bag.add(itemId, count, stackMaxOf(itemId));
        if (actual > 0L) {
            inventories.save(playerId, bag, version);
        }
        return actual;
    }

    @Override
    public long countOf(String playerId, String itemId) {
        return inventories.findByPlayerId(playerId)
                .map(bag -> bag.countOf(itemId))
                .orElse(0L);
    }

    @Override
    public long remove(String playerId, String itemId, long count) {
        if (count <= 0L) {
            throw new IllegalArgumentException("移除数量必须为正，itemId=" + itemId + ", count=" + count);
        }
        Inventory bag = inventories.findByPlayerId(playerId).orElse(null);
        if (bag == null) {
            return 0L;
        }
        long version = inventories.versionOf(playerId);
        if (isInstanced(itemId)) {
            // 装备按件扣，同样"不足则整笔不扣"：一件带着强化等级的装备不能被扣掉半件
            int removedCount = bag.removeEquips(itemId, (int) count).size();
            if (removedCount > 0) {
                inventories.save(playerId, bag, version);
            }
            return removedCount;
        }
        // Inventory.remove 是原子的：不足则完全不扣，绝不扣成负数（B04 验收 10）
        long removed = bag.remove(itemId, count);
        if (removed > 0L) {
            inventories.save(playerId, bag, version);
        }
        return removed;
    }

    @Override
    public int capacityUsed(String playerId) {
        return inventories.findByPlayerId(playerId).map(Inventory::capacityUsed).orElse(0);
    }

    @Override
    public int capacityMax(String playerId) {
        return inventories.findByPlayerId(playerId)
                .map(Inventory::capacityMax)
                .orElse((int) configs.longParam("BAG_INITIAL_CAPACITY"));
    }

    /**
     * 这个 itemId 是否应按「一件一个实例」持有 —— 目前只有装备。
     *
     * <p>判据取 {@code ItemCfg.type == EQUIP} 而不是「id 以 eq_ 开头」：后者是客户端
     * {@code HeroPanel} 当年偷懒的猜法，把它抄进服务端就等于把一条命名巧合变成业务规则。
     */
    private boolean isInstanced(String itemId) {
        return configs.get(ItemCfg.class, itemId).type() == ItemCfg.Type.EQUIP;
    }

    /** 从 item 表读堆叠上限。道具不在表里就直接报错 —— 静默当成「无上限」会让配置漏填变成刷道具漏洞。 */
    private long stackMaxOf(String itemId) {
        ItemCfg item = configs.get(ItemCfg.class, itemId);
        return item.stackMax();
    }

    private Inventory loadOrCreate(String playerId) {
        return inventories.findByPlayerId(playerId).orElseGet(() -> {
            Inventory fresh = Inventory.empty((int) configs.longParam("BAG_INITIAL_CAPACITY"));
            inventories.insertIfAbsent(playerId, fresh);
            return inventories.findByPlayerId(playerId)
                    .orElseThrow(() -> new IllegalStateException("背包创建后立即读不到: " + playerId));
        });
    }
}
