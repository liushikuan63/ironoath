package com.ironoath.core.reward;

import java.util.ArrayList;
import java.util.List;

/**
 * 职责：通用奖励发放器实现 —— B04 本批次的核心。
 * 依赖：仅 {@link RewardPorts} 里的四个端口（纯 Java，零框架、零数据库）。
 *
 * <p><b>尽力发放语义</b>：一条奖励溢出或失败不影响同批其它奖励。
 * 这与扣减的原子语义相反 —— 扣减要么全扣要么不扣，发放则要尽量让玩家拿到能拿的部分。
 * 理由是两者的失败后果不对称：少扣了资源可以补扣，少给了奖励玩家会直接投诉。
 *
 * <p>三段式结果，每一段都必须显式返回，不允许静默：
 * <ol>
 *   <li>{@code granted}：实际到账的部分</li>
 *   <li>{@code overflow}：因容量/堆叠上限被截断的部分 → 转邮件（除非 ctx 明确禁止）</li>
 *   <li>{@code compensationId}：抛异常的部分 → 进补偿队列</li>
 * </ol>
 *
 * <p>顺序保证：按入参顺序逐条发放，因此 {@code granted} 的顺序就是客户端飘字的播放顺序
 * （B04 §6 要求多个奖励排队播放、不可同时堆叠遮挡）。
 */
public final class RewardGrantor implements RewardService {

    private final RewardPorts.Wallet wallet;
    private final RewardPorts.Bag bag;
    private final RewardPorts.Mailbox mailbox;
    private final RewardPorts.Compensation compensation;
    private final RewardPorts.Extras extras;
    private final java.util.function.LongSupplier clock;

    /**
     * @param clock 服务端时间源（毫秒）。<b>必须由调用方注入</b>，
     *              game-core 里不允许出现 {@code System.currentTimeMillis()} ——
     *              那会让发放逻辑无法在单测里控制时间，也就无法验证惰性结算与过期判定。
     *              生产传入 {@code TimeService::serverNow}，单测传入可控的时间持有器。
     */
    public RewardGrantor(RewardPorts.Wallet wallet, RewardPorts.Bag bag, RewardPorts.Mailbox mailbox,
                         RewardPorts.Compensation compensation, RewardPorts.Extras extras,
                         java.util.function.LongSupplier clock) {
        if (wallet == null || bag == null || mailbox == null || compensation == null || extras == null) {
            throw new IllegalArgumentException("发放器的四个下游端口都不得为 null");
        }
        if (clock == null) {
            throw new IllegalArgumentException("时间源不得为 null：game-core 不读系统时钟");
        }
        this.wallet = wallet;
        this.bag = bag;
        this.mailbox = mailbox;
        this.compensation = compensation;
        this.extras = extras;
        this.clock = clock;
    }

    @Override
    public GrantResult grant(String playerId, List<RewardItem> rewards, RewardContext ctx) {
        if (playerId == null || playerId.isBlank()) {
            throw new IllegalArgumentException("playerId 不得为空");
        }
        if (ctx == null) {
            throw new IllegalArgumentException("RewardContext 不得为 null：没有来源的发奖无法归因");
        }
        if (rewards == null || rewards.isEmpty()) {
            return GrantResult.full(List.of());
        }

        if (ctx.durableGold()) return grantGoldOnce(playerId, rewards, ctx);
        if (ctx.durableItems()) return grantItemsOnce(playerId,rewards,ctx);

        long now = clock.getAsLong();
        List<RewardItem> granted = new ArrayList<>(rewards.size());
        List<RewardItem> overflow = new ArrayList<>();
        List<RewardItem> failed = new ArrayList<>();
        // 保留首个失败原因：补偿记录里只写「业务校验未通过」等于没写，
        // 客服与运维拿到补偿单却无法判断该补什么、为什么失败
        Throwable firstCause = null;

        for (RewardItem reward : rewards) {
            try {
                applyOne(playerId, reward, now, granted, overflow);
            } catch (RuntimeException e) {
                // 单条失败不中断整批：其余奖励照常发放，失败的进补偿队列
                failed.add(reward);
                if (firstCause == null) {
                    firstCause = e;
                }
            }
        }

        String mailId = null;
        if (!overflow.isEmpty() && ctx.overflowToMail()) {
            mailId = mailbox.sendOverflow(playerId, List.copyOf(overflow), ctx);
        }
        String compensationId = null;
        if (!failed.isEmpty()) {
            compensationId = compensation.record(playerId, List.copyOf(failed), ctx, firstCause);
        }
        return new GrantResult(granted, overflow, mailId, compensationId);
    }

    /** Frozen ordinary claims use per-owner receipts, then one stable overflow mail. No catch-and-compensate replay. */
    @Override
    public GrantResult grantQuest(String playerId, List<FrozenQuestReward> rewards, RewardContext ctx) {
        if (playerId == null || playerId.isBlank() || ctx == null || !ctx.durableQuest() || !ctx.overflowToMail())
            throw new IllegalArgumentException("普通任务需要稳定计划上下文");
        long now = clock.getAsLong();
        var granted = new ArrayList<RewardItem>();
        var overflow = new ArrayList<RewardItem>();
        var resourcePending = new ArrayList<String>();
        var itemPending = new ArrayList<String>();
        for (int index = 0; index < rewards.size(); index++) {
            var frozen = rewards.get(index);
            var reward = frozen.reward();
            String key = ctx.traceId() + ":part:" + index;
            var part = new RewardContext(ctx.source(), ctx.sourceRef(), key, true, ctx.claimFacts());
            if (reward.type() == RewardType.RESOURCE || reward.type() == RewardType.STAMINA) {
                var accepted = wallet.grantQuestResourceOnce(playerId, reward, part, now);
                if (accepted.creditedNow() > 0) granted.add(reward.withCount(accepted.creditedNow()));
                var receipt = accepted.receipt();
                if (receipt.overflow() > 0) overflow.add(reward.withCount(receipt.overflow()));
                if (receipt.pendingOverflow()) resourcePending.add(key);
                continue;
            }
            var conversion = frozen.itemConversion();
            if (reward.type() == RewardType.HERO) {
                var accepted = extras.grantQuestHeroOnce(playerId, frozen, part, now);
                if (accepted.receipt().obtained()) {
                    if (accepted.acceptedNow()) granted.add(reward);
                    continue;
                }
                // A duplicate decision is durable with the roster, while its fragments belong to Inventory.
                conversion = accepted.receipt().reward().itemConversion();
                if (conversion == null) continue;
            }
            if (conversion == null) throw new IllegalArgumentException("任务道具缺少冻结转换");
            var itemContext = new RewardContext("quest_item", ctx.sourceRef(), key, true, ctx.claimFacts());
            var accepted = bag.grantQuestItemsOnce(playerId, java.util.Map.of(conversion.itemId(), conversion.count()),
                    java.util.Map.of(conversion.itemId(), conversion.stackMax()), itemContext, now);
            long credited = accepted.creditedNow().getOrDefault(conversion.itemId(), 0L);
            if (credited > 0) granted.add(reward.type() == RewardType.HERO
                    ? conversion.reward().withCount(credited) : reward.withCount(credited));
            accepted.receipt().overflow().forEach((id, count) -> overflow.add(new RewardItem(RewardType.ITEM, id, count)));
            if (accepted.receipt().pendingOverflow()) itemPending.add(key);
        }
        String mailId = null;
        if (!resourcePending.isEmpty() || !itemPending.isEmpty()) {
            mailId = mailbox.sendOverflow(playerId, List.copyOf(overflow), ctx);
            for (String key : resourcePending) wallet.completeResourceOverflow(playerId, key, mailId);
            for (String key : itemPending) bag.completeItemOverflow(playerId, key, mailId);
        }
        return new GrantResult(granted, overflow, mailId, null);
    }

    /** Whole mail plan owns combined overflow; bag capacity is allocated in original order in one CAS. */
    @Override public GrantResult grantMailAttachments(String playerId,List<FrozenMailReward> rewards,RewardContext ctx) {
        if(playerId==null||playerId.isBlank()||ctx==null||!ctx.durableMailAttachments()||!ctx.overflowToMail()
                ||!ctx.sourceRef().startsWith("mail:")||!ctx.claimFacts().contains("mail-plan-owned")||rewards==null||rewards.isEmpty())
            throw new IllegalArgumentException("混合邮件需要冻结计划");
        return grantFrozenAttachments(playerId,rewards,ctx);
    }
    @Override public GrantResult grantBattlePass(String playerId,List<FrozenMailReward> rewards,RewardContext ctx) {
        if(playerId==null||playerId.isBlank()||ctx==null||!ctx.durableBattlePass()||!ctx.overflowToMail()
                ||!ctx.sourceRef().startsWith("battlepass:")||!ctx.claimFacts().contains("battlepass-plan-owned")||rewards==null||rewards.isEmpty())
            throw new IllegalArgumentException("战令需要独立冻结计划身份");
        return grantFrozenAttachments(playerId,rewards,ctx);
    }
    @Override public GrantResult grantPaid(String playerId, List<FrozenMailReward> rewards, RewardContext ctx) {
        if (playerId == null || playerId.isBlank() || ctx == null || !ctx.durablePaidClaim() || !ctx.overflowToMail()
                || !ctx.sourceRef().startsWith("paid:") || !ctx.claimFacts().contains("paid-plan-owned")
                || rewards == null || rewards.isEmpty())
            throw new IllegalArgumentException("付费奖励需要独立冻结计划身份");
        return grantFrozenAttachments(playerId, rewards, ctx);
    }
    @Override
    public GrantResult grantPaidOrder(String playerId, com.ironoath.core.pay.PaidOrderPlan plan, RewardContext ctx) {
        if (playerId == null || playerId.isBlank() || plan == null || !plan.frozen() || ctx == null
                || !ctx.durablePaidOrder() || !ctx.overflowToMail()
                || !plan.businessKey().equals(ctx.sourceRef()) || !plan.businessKey().equals(ctx.traceId())
                || !ctx.claimFacts().contains("paid-plan-owned"))
            throw new IllegalArgumentException("普通付费订单需要独立的完整冻结计划身份");
        var assets = new ArrayList<FrozenMailReward>();
        var cumulative = new ArrayList<RewardItem>();
        for (int index = 0; index < plan.entries().size(); index++) {
            var entry = plan.entries().get(index);
            var part = new RewardContext(ctx.source(), ctx.sourceRef(), ctx.traceId() + ":part:" + index,
                    true, ctx.claimFacts());
            if (entry.privilege() != null) {
                extras.grantPaidOrderPrivilegeOnce(playerId, entry, part, plan.acceptedAt());
                cumulative.add(entry.reward());
            } else if (entry.hero() != null) {
                var frozen = entry.hero();
                boolean obtained = frozen.reward().type() == RewardType.HERO
                        && extras.grantPaidOrderHeroOnce(playerId, frozen, part, plan.acceptedAt()).receipt().obtained();
                if (obtained) {
                    cumulative.add(entry.reward());
                } else if (frozen.itemConversion() != null) {
                    var conversion = frozen.itemConversion();
                    assets.add(new FrozenMailReward(conversion.reward(), false, conversion.stackMax()));
                    cumulative.add(conversion.reward());
                }
            } else {
                assets.add(entry.asset());
                cumulative.add(entry.reward());
            }
        }
        var delivery = assets.isEmpty() ? new GrantResult(List.of(), List.of(), null, null)
                : grantFrozenAttachments(playerId, assets, ctx);
        // Asset methods report this attempt's delta. Order history needs every accepted line on recovery.
        return new GrantResult(List.copyOf(cumulative), delivery.overflow(), delivery.mailId(), null);
    }

    private GrantResult grantFrozenAttachments(String playerId,List<FrozenMailReward> rewards,RewardContext ctx) {
        long now=clock.getAsLong();
        var granted=new ArrayList<RewardItem>();var overflow=new ArrayList<RewardItem>();
        var resourcePending=new ArrayList<String>();String itemPending=null,equipmentPending=null,goldPending=null;
        boolean bagDone=false,goldDone=false;
        for(int index=0;index<rewards.size();index++) {
            var frozen=rewards.get(index);var reward=frozen.reward();
            if(reward.type()==RewardType.ITEM) {
                if(bagDone)continue;bagDone=true;
                var bagPlan=rewards.stream().filter(f->f.reward().type()==RewardType.ITEM).toList();
                var accepted = ctx.durablePaid() ? bag.grantPaidBagOnce(playerId, bagPlan, ctx, now)
                        : ctx.durableBattlePass() ? bag.grantBattlePassBagOnce(playerId, bagPlan, ctx, now)
                        : bag.grantMailBagOnce(playerId, bagPlan, ctx, now);
                accepted.creditedNow().forEach((item,n)->granted.add(new RewardItem(RewardType.ITEM,item,n)));
                var credits=new java.util.HashMap<String,Long>();
                if(accepted.items()!=null){credits.putAll(accepted.items().credited());if(accepted.items().pendingOverflow())itemPending=accepted.items().businessKey();}
                if(accepted.equipment()!=null){accepted.equipment().credited().forEach((item,n)->credits.merge(item,n,Math::addExact));if(accepted.equipment().pendingOverflow())equipmentPending=accepted.equipment().businessKey();}
                // Reconstruct overflow in original bag-line order, including duplicate item lines.
                for(var line:bagPlan){var got=line.reward();long credited=Math.min(got.count(),credits.getOrDefault(got.id(),0L));credits.put(got.id(),credits.getOrDefault(got.id(),0L)-credited);
                    if(got.count()>credited)overflow.add(got.withCount(got.count()-credited));}
            } else if(reward.type()==RewardType.RESOURCE&&"GOLD".equals(reward.id())) {
                if(goldDone)continue;goldDone=true;long count=0;
                for(var f:rewards)if(f.reward().type()==RewardType.RESOURCE&&"GOLD".equals(f.reward().id()))count=Math.addExact(count,f.reward().count());
                var part=new RewardContext(ctx.durablePaid()?"paid_gold":"free_gold",ctx.sourceRef(),ctx.frozenGoldKey(),true,ctx.claimFacts());
                var accepted=wallet.grantGoldOnce(playerId,count,part,now);
                if(accepted.creditedNow()>0)granted.add(new RewardItem(RewardType.RESOURCE,"GOLD",accepted.creditedNow()));
                if(accepted.receipt().overflow()>0)overflow.add(new RewardItem(RewardType.RESOURCE,"GOLD",accepted.receipt().overflow()));
                if(accepted.receipt().pendingOverflow())goldPending=part.traceId();
            } else {
                String key=ctx.traceId()+":part:"+index;
                var part=new RewardContext(ctx.source(),ctx.sourceRef(),key,true,ctx.claimFacts());
                var accepted = ctx.durablePaid() ? wallet.grantPaidResourceOnce(playerId, reward, part, now)
                        : ctx.durableBattlePass() ? wallet.grantBattlePassResourceOnce(playerId, reward, part, now)
                        : wallet.grantMailResourceOnce(playerId, reward, part, now);
                if(accepted.creditedNow()>0)granted.add(reward.withCount(accepted.creditedNow()));
                if(accepted.receipt().overflow()>0)overflow.add(reward.withCount(accepted.receipt().overflow()));
                if(accepted.receipt().pendingOverflow())resourcePending.add(key);
            }
        }
        String mailId=null;
        if(!resourcePending.isEmpty()||itemPending!=null||equipmentPending!=null||goldPending!=null) {
            mailId=mailbox.sendOverflow(playerId,List.copyOf(overflow),ctx);
            for(String key:resourcePending)wallet.completeResourceOverflow(playerId,key,mailId);
            if(goldPending!=null)wallet.completeGoldOverflow(playerId,goldPending,mailId);
            if(itemPending!=null)bag.completeItemOverflow(playerId,itemPending,mailId);
            if(equipmentPending!=null)bag.completeEquipmentOverflow(playerId,equipmentPending,mailId);
        }
        return new GrantResult(granted,overflow,mailId,null);
    }

    @Override
    public GrantResult grantMailResources(String playerId, List<RewardItem> rewards, RewardContext ctx) {
        if (playerId == null || playerId.isBlank() || ctx == null || !ctx.durableMailResources() || !ctx.overflowToMail()
                || rewards == null || rewards.isEmpty() || rewards.stream().anyMatch(r -> r == null || "GOLD".equals(r.id())
                    || r.type() != RewardType.RESOURCE && r.type() != RewardType.STAMINA))
            throw new IllegalArgumentException("仅支持已冻结的普通非金币资源邮件");
        var granted = new ArrayList<RewardItem>(); var overflow = new ArrayList<RewardItem>();
        var pending = new ArrayList<String>(); long now = clock.getAsLong();
        for (int index = 0; index < rewards.size(); index++) {
            var reward = rewards.get(index); String key = ctx.traceId() + ":part:" + index;
            var part = new RewardContext(ctx.source(), ctx.sourceRef(), key, true, ctx.claimFacts());
            var accepted = wallet.grantMailResourceOnce(playerId, reward, part, now);
            if (accepted.creditedNow() > 0) granted.add(reward.withCount(accepted.creditedNow()));
            if (accepted.receipt().overflow() > 0) overflow.add(reward.withCount(accepted.receipt().overflow()));
            if (accepted.receipt().pendingOverflow()) pending.add(key);
        }
        String mailId = null;
        if (!pending.isEmpty()) {
            mailId = mailbox.sendOverflow(playerId, List.copyOf(overflow), ctx);
            for (String key : pending) wallet.completeResourceOverflow(playerId, key, mailId);
        }
        return new GrantResult(granted, overflow, mailId, null);
    }

    @Override
    public boolean hasMailAttachmentClaim(String playerId, String mailId) {
        return wallet.hasGoldClaim(playerId, "mail_gold:" + mailId)
                || bag.hasItemClaim(playerId, "mail_item:" + mailId)
                || bag.hasItemClaim(playerId, "mail_items:" + mailId);
    }


    private GrantResult grantItemsOnce(String playerId,List<RewardItem> rewards,RewardContext ctx) {
        var items=new java.util.LinkedHashMap<String,Long>();
        for(var reward:rewards){if(reward.type()!=RewardType.ITEM)throw new IllegalArgumentException("持久材料领取不能混合奖励");items.merge(reward.id(),reward.count(),Math::addExact);}
        return deliverItems(playerId,bag.grantItemsOnce(playerId,items,ctx,clock.getAsLong()));
    }
    private GrantResult deliverItems(String playerId,RewardPorts.Bag.ItemGrant accepted) {
        var receipt=accepted.receipt();var overflow=receipt.overflow().entrySet().stream().map(e->new RewardItem(RewardType.ITEM,e.getKey(),e.getValue())).toList();
        String mailId=receipt.overflowMailId();
        if(receipt.pendingOverflow()){
            mailId=mailbox.sendOverflow(playerId,overflow,new RewardContext(receipt.source(),receipt.sourceRef(),receipt.businessKey(),true,receipt.facts()));
            bag.completeItemOverflow(playerId,receipt.businessKey(),mailId);
        }
        var granted=accepted.creditedNow().entrySet().stream().map(e->new RewardItem(RewardType.ITEM,e.getKey(),e.getValue())).toList();
        return new GrantResult(granted,overflow,mailId,null);
    }
    @Override public void recoverItemClaims(String playerId) {
        for (var receipt : bag.pendingItemClaims(playerId)) {
            // Quest's frozen plan owns the combined resource/item mail and its original expiry.
            if ("quest_item".equals(receipt.source()) || (receipt.facts().contains("mail-plan-owned")||receipt.facts().contains("battlepass-plan-owned")||receipt.facts().contains("paid-plan-owned"))) continue;
            grantItemsOnce(playerId, receipt.requested().entrySet().stream()
                    .map(e -> new RewardItem(RewardType.ITEM, e.getKey(), e.getValue())).toList(),
                    new RewardContext(receipt.source(), receipt.sourceRef(), receipt.businessKey(), true, receipt.facts()));
        }
    }

    private GrantResult grantGoldOnce(String playerId, List<RewardItem> rewards, RewardContext ctx) {
        long amount = 0;
        for (var reward : rewards) {
            if (reward.type() != RewardType.RESOURCE || !"GOLD".equals(reward.id()))
                throw new IllegalArgumentException("持久金币领取不接受混合奖励");
            amount = Math.addExact(amount, reward.count());
        }
        // 异常向上返回，已落盘的收据由读取/重试恢复，不能另建一份可能重复增发的普通补偿。
        return deliverGold(playerId, wallet.grantGoldOnce(playerId, amount, ctx, clock.getAsLong()));
    }

    private GrantResult deliverGold(String playerId, RewardPorts.Wallet.GoldGrant accepted) {
        var receipt = accepted.receipt();
        List<RewardItem> overflow = receipt.overflow() == 0 ? List.of()
                : List.of(new RewardItem(RewardType.RESOURCE, "GOLD", receipt.overflow()));
        String mailId = receipt.overflowMailId();
        if (receipt.pendingOverflow()) {
            mailId = mailbox.sendOverflow(playerId, overflow, new RewardContext(receipt.source(),
                    receipt.sourceRef(), receipt.businessKey(), true, receipt.facts()));
            wallet.completeGoldOverflow(playerId, receipt.businessKey(), mailId);
        }
        List<RewardItem> granted = accepted.creditedNow() == 0 ? List.of()
                : List.of(new RewardItem(RewardType.RESOURCE, "GOLD", accepted.creditedNow()));
        return new GrantResult(granted, overflow, mailId, null, accepted.reusedReceipt());
    }

    @Override
    public GrantResult grantGoldBatch(String playerId, List<RewardPorts.Wallet.GoldRequest> requests) {
        var accepted = wallet.grantGoldBatchOnce(playerId, requests, clock.getAsLong());
        long granted = 0; long overflow = 0; String firstMailId = null;
        for (var item : accepted) {
            var result = deliverGold(playerId, item);
            granted = Math.addExact(granted, item.creditedNow());
            overflow = Math.addExact(overflow, item.receipt().overflow());
            if (firstMailId == null) firstMailId = result.mailId();
        }
        return new GrantResult(granted == 0 ? List.of() : List.of(new RewardItem(RewardType.RESOURCE, "GOLD", granted)),
                overflow == 0 ? List.of() : List.of(new RewardItem(RewardType.RESOURCE, "GOLD", overflow)), firstMailId, null);
    }

    @Override
    public void recoverGoldClaims(String playerId) {
        for (var receipt : wallet.pendingGoldClaims(playerId)) {
            if((receipt.facts().contains("mail-plan-owned")||receipt.facts().contains("battlepass-plan-owned")||receipt.facts().contains("paid-plan-owned")))continue;
            grantGoldOnce(playerId, List.of(new RewardItem(RewardType.RESOURCE, "GOLD", receipt.requested())),
                    new RewardContext(receipt.source(), receipt.sourceRef(), receipt.businessKey(), true, receipt.facts()));
        }
    }

    private void applyOne(String playerId, RewardItem reward, long now,
                          List<RewardItem> granted, List<RewardItem> overflow) {
        long requested = reward.count();
        long actual = switch (reward.type()) {
            // 体力是 resource 表里的一行（kind=STAMINA），所以走 Wallet。
            // Wallet 的实现已经保证「绝不加到超过上限」，那正是 B09 §5 的
            // 「溢出不累积超上限」；走 Extras 就得把同一条保证再实现一遍
            case RESOURCE, STAMINA -> wallet.grant(playerId, reward.id(), requested, now);
            case ITEM -> bag.add(playerId, reward.id(), requested);
            case HERO, HERO_FRAGMENT, PRIVILEGE ->
                    extras.grant(playerId, reward.type(), reward.id(), requested, now);
        };
        if (actual < 0L) {
            throw new IllegalStateException("下游返回了负的发放量，type=" + reward.type()
                    + ", id=" + reward.id() + ", actual=" + actual);
        }
        if (actual > 0L) {
            granted.add(reward.withCount(actual));
        }
        long rest = requested - actual;
        if (rest > 0L) {
            overflow.add(reward.withCount(rest));
        }
    }
}
