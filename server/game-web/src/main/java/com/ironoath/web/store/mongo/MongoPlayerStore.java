package com.ironoath.web.store.mongo;

import com.ironoath.core.player.PlayerBrief;
import com.ironoath.core.player.PlayerRepository;
import com.ironoath.core.player.PlayerSave;
import com.mongodb.client.result.UpdateResult;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.data.mongodb.core.MongoTemplate;
import org.springframework.data.mongodb.core.query.Criteria;
import org.springframework.data.mongodb.core.query.Query;
import org.springframework.data.mongodb.core.query.Update;

import java.util.Collection;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.OptionalLong;
import java.util.Set;

/**
 * 职责：玩家仓储的 MongoDB 实现（生产存储）。
 * 依赖：Spring Data MongoDB、game-core 的 PlayerRepository 端口。
 *
 * <p>用 {@link MongoTemplate} 而不是 Spring Data Repository（B01 开放问题 3 的决定）：
 * 本项目需要「按版本条件更新」的乐观锁、按 deviceId 唯一索引做原子插入、
 * 后续批次还要用 MongoDB 事务配合 Redisson 锁扣资源（B00 陷阱 3）。
 * 派生查询方法名那套抽象在这些场景下反而要绕回 Template，不如一开始就用 Template。
 *
 * <p>{@link #insertIfAbsent} 依赖 deviceId 的唯一索引来保证原子性 —— 绝不使用「先查后插」，
 * 那样两个并发请求会同时查到不存在然后都插入，产生一个设备两份存档。
 */
public final class MongoPlayerStore implements PlayerRepository {

    private static final Logger LOG = LoggerFactory.getLogger(MongoPlayerStore.class);

    private final MongoTemplate mongo;

    public MongoPlayerStore(MongoTemplate mongo) {
        this.mongo = mongo;
    }

    @Override
    public boolean supportsIndependentPlayerLocks(Collection<String> playerIds) {
        if (playerIds == null || playerIds.stream().anyMatch(id -> id == null || id.isBlank())) return false;
        if (org.springframework.transaction.support.TransactionSynchronizationManager.isSynchronizationActive()
                || org.springframework.transaction.support.TransactionSynchronizationManager.isActualTransactionActive()
                || !org.springframework.transaction.support.TransactionSynchronizationManager.getResourceMap().isEmpty()
                || org.springframework.data.mongodb.MongoDatabaseUtils.isTransactionActive(mongo.getMongoDatabaseFactory())) return false;
        var annotation = PlayerDocument.class.getAnnotation(org.springframework.data.mongodb.core.mapping.Document.class);
        if (annotation != null && !annotation.collation().isBlank()) return false;
        var converter = mongo.getConverter();
        if (converter.getClass() != org.springframework.data.mongodb.core.convert.MappingMongoConverter.class) return false;
        var entity = converter.getMappingContext().getRequiredPersistentEntity(PlayerDocument.class);
        if (converter.getCustomConversions().hasValueConverter(entity.getIdProperty())
                || converter.getCustomConversions().hasCustomWriteTarget(String.class)) return false;
        // Unknown codecs may rewrite otherwise distinct mapped keys. Do not guess their equality rules.
        var codecs = mongo.getCollection(PlayerDocument.COLLECTION).getCodecRegistry();
        try {
            if (codecs.get(org.bson.Document.class).getClass() != org.bson.codecs.DocumentCodec.class
                    || codecs.get(String.class).getClass() != org.bson.codecs.StringCodec.class
                    || codecs.get(org.bson.types.ObjectId.class).getClass() != org.bson.codecs.ObjectIdCodec.class) return false;
        } catch (org.bson.codecs.configuration.CodecConfigurationException unknown) { return false; }
        // No identity/metadata cache: collection collation may change between batches.
        org.bson.Document metadata;
        try {
            metadata = mongo.getDb().listCollections().filter(new org.bson.Document("name", PlayerDocument.COLLECTION)).first();
        } catch (com.mongodb.MongoCommandException failure) {
            if (failure.getErrorCode() == 13) return false;
            throw failure;
        }
        if (metadata == null || !PlayerDocument.COLLECTION.equals(metadata.get("name"))
                || !"collection".equals(metadata.get("type"))
                || !(metadata.get("options") instanceof org.bson.Document options)) return false;
        if (options.containsKey("collation") && (!(options.get("collation") instanceof org.bson.Document collation)
                || !"simple".equals(collation.get("locale")))) return false;
        var mapper = new org.springframework.data.mongodb.core.convert.QueryMapper(converter);
        Map<Object, String> owners = new LinkedHashMap<>();
        for (String raw : new LinkedHashSet<>(playerIds)) {
            var mapped = mapper.getMappedObject(Query.query(Criteria.where("_id").is(raw)).getQueryObject(), entity);
            Object key = mapped.get("_id");
            if (key instanceof String text) {
                if (!java.nio.charset.StandardCharsets.UTF_8.newEncoder().canEncode(text)) return false;
            } else if (!(key instanceof org.bson.types.ObjectId)) return false;
            // DocumentCodec may use its own inner registry. Class names alone do not prove wire identity.
            var logical = mapped.toBsonDocument(org.bson.Document.class, codecs).get("_id");
            if (!supportedKey(logical)) return false;
            org.bson.BsonValue physical;
            try (var bytes = new org.bson.io.BasicOutputBuffer(); var writer = new org.bson.BsonBinaryWriter(bytes)) {
                codecs.get(org.bson.Document.class).encode(writer, mapped, org.bson.codecs.EncoderContext.builder().build());
                physical = new org.bson.RawBsonDocument(bytes.toByteArray()).get("_id");
            }
            if (!supportedKey(physical)) return false;
            String previous = owners.putIfAbsent(physical, raw);
            if (previous != null && !previous.equals(raw)) return false;
        }
        return true;
    }

    private static boolean supportedKey(org.bson.BsonValue key) {
        return key != null && (key.isObjectId() || (key.isString()
                && java.nio.charset.StandardCharsets.UTF_8.newEncoder().canEncode(key.asString().getValue())));
    }

    @Override
    public Optional<PlayerSave> findByPlayerId(String playerId) {
        if (playerId == null) {
            return Optional.empty();
        }
        PlayerDocument doc = mongo.findById(playerId, PlayerDocument.class, PlayerDocument.COLLECTION);
        return Optional.ofNullable(doc).map(PlayerDocumentMapper::toDomain);
    }

    @Override
    public Optional<PlayerSave> findByDeviceId(String deviceId) {
        if (deviceId == null) {
            return Optional.empty();
        }
        PlayerDocument doc = mongo.findOne(
                Query.query(Criteria.where("deviceId").is(deviceId)),
                PlayerDocument.class,
                PlayerDocument.COLLECTION);
        return Optional.ofNullable(doc).map(PlayerDocumentMapper::toDomain);
    }

    @Override
    public Optional<PlayerSave> findAndTouchLoginByDeviceId(String deviceId, long now) {
        if (deviceId == null) return Optional.empty();
        // findAndModify 默认返回更新前的文档。回拨或同刻登录也要读到已有账号。
        var previous = mongo.findAndModify(Query.query(Criteria.where("deviceId").is(deviceId)),
                new Update().max("lastLoginAt", now), PlayerDocument.class, PlayerDocument.COLLECTION);
        return Optional.ofNullable(previous).map(PlayerDocumentMapper::toDomain);
    }

    @Override
    public OptionalLong findMatchPower(String playerId) {
        if (playerId == null) return OptionalLong.empty();
        PlayerMatchPowerDocument doc = mongo.findOne(matchPowerQuery(playerId),
                PlayerMatchPowerDocument.class, PlayerDocument.COLLECTION);
        return doc == null ? OptionalLong.empty()
                : OptionalLong.of(doc.power() == null ? 0L : doc.power().matchPower());
    }

    static Query matchPowerQuery(String playerId) {
        Query query = Query.query(Criteria.where("_id").is(playerId));
        query.fields().include("power.matchPower");
        return query;
    }

    @Override
    public Map<String, PlayerSave> findByPlayerIds(Collection<String> playerIds) {
        // 一次 $in 查询而不是 N 次 findById：目标搜索的候选池可能上千，
        // N 次往返的延迟会直接变成玩家点一次「搜索」的等待时间
        Set<String> ids = distinctIds(playerIds);
        if (ids.isEmpty()) {
            return Map.of();
        }
        List<PlayerDocument> docs = mongo.find(
                Query.query(Criteria.where("_id").in(ids)),
                PlayerDocument.class,
                PlayerDocument.COLLECTION);
        Map<String, PlayerSave> out = new LinkedHashMap<>(docs.size());
        for (PlayerDocument doc : docs) {
            out.put(doc.playerId(), PlayerDocumentMapper.toDomain(doc));
        }
        return out;
    }

    @Override
    public Map<String, PlayerBrief> findBriefs(Collection<String> playerIds) {
        Set<String> ids = distinctIds(playerIds);
        if (ids.isEmpty()) {
            return Map.of();
        }
        // 同一个 _id $in，只是多带一条字段投影：省的不是往返，是搬回来的字节与反序列化
        // （理由见端口注释）。投影列表与读模型由 PlayerBriefProjectionQueryTest 钉住 ——
        // 漏一列的症状不是报错，而是"内存版全绿、生产那一列恒为 0"
        List<PlayerBriefDocument> docs = mongo.find(briefQuery(ids),
                PlayerBriefDocument.class, PlayerDocument.COLLECTION);
        Map<String, PlayerBrief> out = new LinkedHashMap<>(docs.size());
        for (PlayerBriefDocument doc : docs) {
            out.put(doc.playerId(), PlayerDocumentMapper.toBrief(doc));
        }
        return out;
    }

    /**
     * 投影口的那条查询。单独抽出来是为了让它能被直接断言：往返计数看不见"少搬了整档"，
     * 而这条读法的价值全在 {@code $in} 的过滤面与字段投影的列集合上。
     */
    static Query briefQuery(Set<String> ids) {
        Query query = Query.query(Criteria.where("_id").in(ids));
        query.fields().include("nickName", "cityLevel", "lastLoginAt", "power");
        return query;
    }

    @Override
    public OptionalLong findCreatedAt(String playerId) {
        if (playerId == null || playerId.isBlank()) {
            return OptionalLong.empty();
        }
        PlayerCreatedAtDocument doc = mongo.find(createdAtQuery(playerId),
                        PlayerCreatedAtDocument.class, PlayerDocument.COLLECTION)
                .stream().findFirst().orElse(null);
        // 老文档没有 createdAt 这一位时读成 0：调用方按"这个人还没有个人锚"处理，不是报错
        return doc == null ? OptionalLong.empty() : OptionalLong.of(doc.createdAt());
    }

    /**
     * 建档时刻那条窄读查询。与 {@link #briefQuery} 同一条理由单独抽出来：
     * 窄读口省的是字节，而字节在往返计数上不可见 —— 只能直接断言这条查询。
     */
    static Query createdAtQuery(String playerId) {
        Query query = Query.query(Criteria.where("_id").is(playerId));
        query.fields().include("createdAt");
        return query;
    }

    /** 去掉 null 与空白、保留传入顺序去重 —— 两个批量读口共用，口径不许分叉。 */
    private static Set<String> distinctIds(Collection<String> playerIds) {
        Set<String> ids = new LinkedHashSet<>();
        if (playerIds != null) {
            for (String id : playerIds) {
                if (id != null && !id.isBlank()) {
                    ids.add(id);
                }
            }
        }
        return ids;
    }

    @Override
    public boolean insertIfAbsent(PlayerSave save) {
        if (save == null) {
            throw new IllegalArgumentException("待插入的存档不得为 null");
        }
        try {
            mongo.insert(PlayerDocumentMapper.toDocument(save), PlayerDocument.COLLECTION);
            LOG.info("新建玩家存档成功 playerId={} deviceId={} nickName={}",
                    save.playerId(), save.deviceId(), save.nickName());
            return true;
        } catch (DuplicateKeyException e) {
            // deviceId 唯一索引冲突：说明并发请求已经建过号，交给调用方改读现有存档
            LOG.info("deviceId 已存在，放弃重复建号 deviceId={} playerId={}", save.deviceId(), save.playerId());
            return false;
        }
    }

    @Override
    public void save(PlayerSave save) {
        if (save == null) {
            throw new IllegalArgumentException("待保存的存档不得为 null");
        }
        PlayerDocument doc = PlayerDocumentMapper.toDocument(save);

        // 版本条件写入：只有存储中的 version 与提交的一致才更新，否则说明有并发写入
        Query query = Query.query(Criteria.where("_id").is(save.playerId())
                .and("version").is(save.version()));
        Update update = new Update()
                .set("nickName", doc.nickName())
                .set("avatarId", doc.avatarId())
                .max("lastLoginAt", doc.lastLoginAt())
                .set("lastBotCalibrationAt", doc.lastBotCalibrationAt())
                .set("cityLevel", doc.cityLevel())
                .set("resources", doc.resources())
                .set("power", doc.power())
                .set("pvp", doc.pvp())
                .set("protectUntil", doc.protectUntil())
                // 少这一行的症状不是报错，而是「内存开发一切正常、生产每次重启荣耀都清零」——
                // 两侧写同一批字段这条纪律由 PlayerStoreContractTest 的那条新用例守着
                .set("glory", doc.glory())
                // 引导进度同理：漏这一行的症状是「内存 dev 一切正常、生产每次重启把玩家弹回第 1 步」
                .set("guide", doc.guide())
                .set("harvestLearning", doc.harvestLearning())
                .set("goldClaims", doc.goldClaims())
                .set("resourceClaims", doc.resourceClaims())
                // 付费权益同理，而且这一位的代价是钱：漏写的症状是「买过月卡的号每次重启都变回没买过」，
                // 而 insertIfAbsent 走的是整篇文档，所以新号看起来一切正常 —— 只有更新路径在丢
                .set("paid", doc.paid())
                // 科技同理：漏这一行，研究出来的等级只在内存版活得下来 —— 生产每次重启回到「一行都没研究」
                .set("tech", doc.tech())
                // 礼包弹窗同理，而且这一位是**限购账本**（purchaseDayKey + purchasedCountByGift）：
                // 漏这一行的症状不是报错，而是「内存 dev 里每日限购买一次就灰、生产里同一天可以一直买」——
                // insertIfAbsent 走整篇文档，所以新号看起来一切正常，只有更新路径在丢
                .set("giftPopup", doc.giftPopup())
                // 外观两位（B24 块③）：漏一行的症状与 giftPopup 同族 —— 内存版一切正常，真 Mongo 上
                // 「买过的头像框下次重读就不见了」。第 21 道门 check-mongo-set-coverage 会盯着这一对
                .set("avatarFrame", doc.avatarFrame())
                .set("ownedAvatarFrames", doc.ownedAvatarFrames())
                .inc("version", 1);

        UpdateResult result = mongo.updateFirst(query, update, PlayerDocument.class, PlayerDocument.COLLECTION);
        if (result.getMatchedCount() == 0L) {
            boolean exists = mongo.exists(
                    Query.query(Criteria.where("_id").is(save.playerId())),
                    PlayerDocument.class,
                    PlayerDocument.COLLECTION);
            if (!exists) {
                throw new IllegalStateException("存档不存在，无法更新：playerId=" + save.playerId());
            }
            throw new IllegalStateException("乐观锁冲突：playerId=" + save.playerId()
                    + "，提交版本=" + save.version() + "。请重读存档后重试。");
        }
        save.incrementVersion();
    }

    @Override
    public void touchLogin(String playerId, long now) {
        // 条件里带 lastLoginAt < now：让「单调前进」由存储层原子保证。
        // 不读文档、不带 version 条件，因此并发登录之间不会互相冲突（见端口方法注释）。
        Query query = Query.query(Criteria.where("_id").is(playerId).and("lastLoginAt").lt(now));
        Update update = new Update().set("lastLoginAt", now);
        mongo.updateFirst(query, update, PlayerDocument.class, PlayerDocument.COLLECTION);
    }
}
