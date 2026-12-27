package com.ironoath.web.store;

import static java.util.concurrent.TimeUnit.SECONDS;
import static org.assertj.core.api.Assertions.assertThat;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.concurrent.CyclicBarrier;
import java.util.concurrent.Executors;

import org.bson.Document;
import org.junit.jupiter.api.Assumptions;
import org.junit.jupiter.api.Test;

import com.ironoath.config.ConfigRegistry;
import com.ironoath.web.social.SocialRulesAssembler;
import com.ironoath.web.social.SocialStore;
import com.ironoath.web.store.memory.InMemorySocialStore;
import com.ironoath.web.store.mongo.MongoSocialStore;
import com.ironoath.web.store.mongo.SocialPlayerDocument;

/** B22 #211：同一玩家的两笔请求争一个名额，已有关注在降限后仍可重复提交。 */
class FollowAdmissionTest {

    @Test
    void memoryLastSlot() throws Exception {
        var store = new InMemorySocialStore();
        race(store, store, null, false);
        race(store, store, null, true);
    }

    @Test
    void mongoLastSlotAcrossTwoStores() throws Exception {
        try (TestMongo db = TestMongo.tryOpen()) {
            Assumptions.assumeTrue(db != null, "隔离 Mongo 不可用，双实例争位未验证");
            var rules = rules();
            var left = new MongoSocialStore(db.template(), rules);
            var right = new MongoSocialStore(db.template(), rules);
            race(left, right, db, false);
            race(left, right, db, true);
        }
    }

    private static void race(SocialStore left, SocialStore right, TestMongo db, boolean same) throws Exception {
        String player = same ? "same" : "different";
        String target = same ? "A" : "B";
        List<String> expected = new ArrayList<>();
        for (int i = 0; i < 49; i++) {
            left.follow(player, "seed-" + i);
            expected.add("seed-" + i);
        }
        assertOrder(right, db, player, expected);
        var start = new CyclicBarrier(2);
        var pool = Executors.newFixedThreadPool(2);
        try {
            var first = pool.submit(() -> {
                start.await(10, SECONDS);
                return left.followIfRoom(player, "A", 50);
            });
            var second = pool.submit(() -> {
                start.await(10, SECONDS);
                return right.followIfRoom(player, target, 50);
            });
            boolean a = first.get(20, SECONDS);
            boolean b = second.get(20, SECONDS);
            assertThat(List.of(a, b)).as(player).containsExactlyInAnyOrder(true, same);
            expected.add(a ? "A" : target);
        } finally {
            pool.shutdownNow();
            assertThat(pool.awaitTermination(10, SECONDS)).isTrue();
        }
        assertOrder(left, db, player, expected);
        assertOrder(right, db, player, expected);
    }

    @Test
    void memoryCapChangesPreserveExistingMembers() {
        changes(new InMemorySocialStore(), null);
    }

    @Test
    void mongoBlockOnlyDocumentSurvivesCapChanges() {
        try (TestMongo db = TestMongo.tryOpen()) {
            Assumptions.assumeTrue(db != null, "隔离 Mongo 不可用，拉黑旧档与降限未验证");
            changes(new MongoSocialStore(db.template(), rules()), db);
        }
    }

    private static void changes(SocialStore store, TestMongo db) {
        store.block("me", "blocked");
        assertThat(store.followedPlayers("me")).isEmpty();
        if (db != null) {
            assertThat(raw(db, "me").containsKey(SocialPlayerDocument.FIELD_FOLLOWED)).isFalse();
        }
        assertThat(store.followIfRoom("me", "A", 2)).isTrue();
        assertThat(store.followIfRoom("me", "B", 2)).isTrue();
        for (long cap : new long[] {2, 1, 0, -1}) {
            assertThat(store.followIfRoom("me", "A", cap)).as("已有目标 cap=%s", cap).isTrue();
            assertThat(store.followIfRoom("me", "C", cap)).as("新增目标 cap=%s", cap).isFalse();
            assertOrder(store, db, "me", List.of("A", "B"));
        }
        store.unfollow("me", "A");
        assertThat(store.followIfRoom("me", "C", 1)).isFalse();
        assertThat(store.followIfRoom("me", "C", 2)).isTrue();
        assertOrder(store, db, "me", List.of("B", "C"));
        assertThat(store.followIfRoom("me", "A", 3)).isTrue();
        assertOrder(store, db, "me", List.of("B", "C", "A"));
        assertThat(store.blockedPlayers("me")).containsExactly("blocked");
        if (db != null) {
            assertThat(raw(db, "me").getList(SocialPlayerDocument.FIELD_BLOCKED, String.class))
                    .containsExactly("blocked");
        }
    }

    // BSON 保留加入顺序，对外返回最近关注在前。
    private static void assertOrder(SocialStore store, TestMongo db, String player, List<String> inserted) {
        var recent = new ArrayList<>(inserted);
        Collections.reverse(recent);
        assertThat(store.followedPlayers(player)).containsExactlyElementsOf(recent);
        if (db != null) {
            assertThat(raw(db, player).getList(SocialPlayerDocument.FIELD_FOLLOWED, String.class))
                    .containsExactlyElementsOf(inserted);
        }
    }

    private static Document raw(TestMongo db, String player) {
        return db.template().getCollection(SocialPlayerDocument.COLLECTION).find(new Document("_id", player)).first();
    }

    private static SocialRulesAssembler rules() {
        for (Path dir = Path.of("").toAbsolutePath(); dir != null; dir = dir.getParent()) {
            Path config = dir.resolve("contract/config");
            if (Files.isDirectory(config)) {
                return new SocialRulesAssembler(ConfigRegistry.loadFromDirectory(config));
            }
        }
        throw new IllegalStateException("找不到 contract/config 目录");
    }
}
