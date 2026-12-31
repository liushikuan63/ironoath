package com.ironoath.web.store.mongo;

import com.ironoath.config.ConfigException;
import com.ironoath.config.ConfigRegistry;
import com.ironoath.config.cfg.ItemCfg;
import com.ironoath.core.bag.Inventory;
import com.ironoath.core.bag.InventoryRepository;
import com.mongodb.client.result.UpdateResult;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.data.mongodb.core.MongoTemplate;
import org.springframework.data.mongodb.core.query.Criteria;
import org.springframework.data.mongodb.core.query.Query;
import org.springframework.data.mongodb.core.query.Update;
import org.bson.Document;

import java.util.Optional;

/**
 * 职责：背包的 MongoDB 实现（生产存储）。
 * 依赖：Spring Data MongoDB、{@link InventoryDocument}。
 *
 * <p>四条契约（读返回副本、保存推进版本、过期版本被拒且不留半个写入、并发插入只有一个赢家）
 * 由 {@code InventoryStoreContractTest}（内存）与 {@code MongoInventoryStoreContractTest}（真实 Mongo）
 * 跑同一份断言保证，不再靠 {@code DEVELOPMENT.md} §四 那句"两套实现语义等价"的承诺。
 *
 * <p>写入用「按 version 条件的 update」而不是整档 replace，理由与 {@link MongoCityStore} 同一条：
 * {@code versionOf} 这种只读一个版本的调用不该付整档传输的代价。
 */
public final class MongoInventoryStore implements InventoryRepository {

    private final MongoTemplate mongo;
    private final ConfigRegistry configs;

    public MongoInventoryStore(MongoTemplate mongo, ConfigRegistry configs) {
        this.mongo = mongo;
        this.configs = configs;
    }

    @Override
    public Optional<Inventory> findByPlayerId(String playerId) {
        return findByPlayerIdForFrozenMail(playerId,java.util.Map.of());
    }

    @Override public Optional<Inventory> findByPlayerIdForFrozenMail(String playerId,java.util.Map<String,Boolean> equipmentById) {
        equipmentById=java.util.Map.copyOf(equipmentById);
        if (playerId == null) {
            return Optional.empty();
        }
        Document raw = mongo.findById(playerId, Document.class,
                InventoryDocument.COLLECTION);
        if(raw==null)return Optional.empty();
        var receipts=InventoryItemClaimCodec.read(raw.get("itemClaims"));
        // Decode this field locally before Spring attempts to instantiate the other historical class.
        Document base=new Document(raw);base.remove("itemClaims");
        Inventory inventory=toDomain(mongo.getConverter().read(InventoryDocument.class,base),receipts,equipmentById);
        inventory.restoreItemClaims(receipts);
        return Optional.of(inventory);
    }

    @Override
    public boolean insertIfAbsent(String playerId, Inventory inventory) {
        if (playerId == null || playerId.isBlank()) {
            throw new IllegalArgumentException("playerId 不得为空");
        }
        if (inventory == null) {
            throw new IllegalArgumentException("背包不得为 null");
        }
        try {
            Document raw=new Document();
            mongo.getConverter().write(new InventoryDocument(playerId,0L,inventory.capacityMax(),
                    inventory.snapshot(),inventory.equipSnapshot(),inventory.nextEquipUid(),null,java.util.List.copyOf(inventory.equipmentClaims().values())),raw);
            raw.put("itemClaims",InventoryItemClaimCodec.write(inventory.itemClaims(),mongo.getConverter()));
            mongo.insert(raw,InventoryDocument.COLLECTION);
            return true;
        } catch (DuplicateKeyException e) {
            return false;
        }
    }

    @Override
    public long save(String playerId, Inventory inventory, long expectedVersion) {
        if (inventory == null) {
            throw new IllegalArgumentException("背包不得为 null");
        }
        Query query = Query.query(Criteria.where("_id").is(playerId).and("version").is(expectedVersion));
        Update update = new Update()
                .set("counts", inventory.snapshot())
                .set("itemClaims", InventoryItemClaimCodec.write(inventory.itemClaims(),mongo.getConverter()))
                // 实例账本必须同一条更新里写：漏了它，"装备去哪了"就成了只有重启才能复现的问题
                .set("equipmentClaims", java.util.List.copyOf(inventory.equipmentClaims().values()))
                .set("equips", inventory.equipSnapshot())
                .set("nextEquipUid", inventory.nextEquipUid())
                .set("capacityMax", inventory.capacityMax())
                .inc("version", 1L);
        UpdateResult result = mongo.updateFirst(query, update, InventoryDocument.class,
                InventoryDocument.COLLECTION);
        if (result.getMatchedCount() == 0L) {
            boolean exists = mongo.exists(Query.query(Criteria.where("_id").is(playerId)),
                    InventoryDocument.class, InventoryDocument.COLLECTION);
            if (!exists) {
                throw new IllegalStateException("背包不存在，无法更新：playerId=" + playerId);
            }
            throw new IllegalStateException("乐观锁冲突：playerId=" + playerId
                    + "，提交版本=" + expectedVersion + "。请重读背包后重试。");
        }
        return expectedVersion + 1L;
    }

    @Override
    public long versionOf(String playerId) {
        Query query=Query.query(Criteria.where("_id").is(playerId));query.fields().include("version");
        Document raw=mongo.findOne(query,Document.class,InventoryDocument.COLLECTION);
        if (raw == null) {
            throw new IllegalStateException("背包不存在：playerId=" + playerId);
        }
        return InventoryItemClaimCodec.whole(raw.get("version"),"version");
    }

    /**
     * 每次调用都新建一份，所以读出去的不是库里的活对象。
     *
     * <p><b>老档的装备在这里迁移</b>：实例化之前 {@code counts} 里就躺着 {@code eq_xxx: 2}，
     * 而那两个字段的读法在 §五⑤ 之后互相矛盾（数量说不清"哪一件强化到几"）。
     * 判据由 {@code item} 表给（哪些 id 是 EQUIP），而"读成没有装备"是明令禁止的结果 ——
     * 迁移失败的那一条会留在 counts 里当普通道具，看得见但穿不了，
     * 而不是从玩家的背包里消失。
     */
    private Inventory toDomain(InventoryDocument doc,java.util.Map<String,com.ironoath.core.bag.ItemClaimReceipt> receipts,java.util.Map<String,Boolean> equipmentById) {
        // Frozen ordinary mail classification survives later ItemCfg changes. Genuine legacy equipment still migrates.
        var frozenStackIds=new java.util.HashSet<String>();
        receipts.values().stream().filter(receipt->(receipt.facts().contains("mail-plan-owned")||receipt.facts().contains("battlepass-plan-owned")||receipt.facts().contains("paid-plan-owned")))
                .forEach(receipt->frozenStackIds.addAll(receipt.requested().keySet()));
        var acceptedEquipmentIds=new java.util.HashSet<String>();
        if(doc.equipmentClaims()!=null)doc.equipmentClaims().forEach(receipt->acceptedEquipmentIds.addAll(receipt.requested().keySet()));
        equipmentById.forEach((id,equipment)->{
            if(equipment&&frozenStackIds.contains(id)||!equipment&&(acceptedEquipmentIds.contains(id)
                    ||doc.equips()!=null&&doc.equips().stream().anyMatch(instance->instance.equipId().equals(id))))
                throw new IllegalStateException("冻结附件分类与已有装备或材料证据冲突，保留待恢复计划");
        });
        Inventory inventory = Inventory.empty(doc.capacityMax());
        inventory.restore(doc.counts(), doc.equips(), doc.capacityMax(),
                doc.nextEquipUid() == null || doc.nextEquipUid() <= 0 ? 1 : doc.nextEquipUid(),
                // 老文档没有这两个字段：null 视作"一件也没有"、0 视作"序号未初始化"
                itemId -> {
                    if(equipmentById.containsKey(itemId))return equipmentById.get(itemId);
                    if(frozenStackIds.contains(itemId))return false;
                    try {
                        return configs.get(ItemCfg.class, itemId).type() == ItemCfg.Type.EQUIP;
                    } catch (ConfigException e) {
                        // item 表里查不到的 id 不该顺手铸成实例（铸出来也是一件不存在的装备），
                        // 留在 counts 里让背包列表把它显出来，比静默变成一件怪装备好查
                        return false;
                    }
                });
        inventory.restoreItemClaims(doc.itemClaims());
        inventory.restoreEquipmentClaims(doc.equipmentClaims());
        return inventory;
    }
}
