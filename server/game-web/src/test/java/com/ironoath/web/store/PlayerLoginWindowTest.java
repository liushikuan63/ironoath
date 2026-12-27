package com.ironoath.web.store;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.util.List;
import java.util.UUID;
import java.util.concurrent.Callable;
import java.util.concurrent.CyclicBarrier;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;

import com.ironoath.core.player.PlayerRepository;
import com.ironoath.web.store.memory.InMemoryPlayerStore;
import com.ironoath.web.store.mongo.MongoPlayerStore;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.Assumptions;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

class PlayerLoginWindowTest {
    private static TestMongo db;

    private static PlayerRepository store(String kind) {
        if (kind.equals("memory")) return new InMemoryPlayerStore();
        if (db == null) db = TestMongo.tryOpen();
        Assumptions.assumeTrue(db != null, "登录单调性需要独立的本地 MongoDB");
        return new MongoPlayerStore(db.template());
    }

    @AfterAll
    static void close() {
        if (db != null) db.close();
    }

    @ParameterizedTest
    @ValueSource(strings = {"memory", "mongo"})
    void savingGameplayAfterLoginKeepsTheNewerLoginTime(String kind) {
        var players = store(kind);
        String id = "p-" + UUID.randomUUID();
        String device = "d-" + id;
        assertThat(players.insertIfAbsent(PlayerStoreContractTest.newSave(id, device))).isTrue();
        var gameplay = players.findByPlayerId(id).orElseThrow();
        var stale = gameplay.copy();
        long login = gameplay.lastLoginAt() + 3_600_000L;
        players.touchLogin(id, login);
        assertThat(players.findByDeviceId(device).orElseThrow().lastLoginAt()).isEqualTo(login);

        gameplay.setCityLevel(2);
        players.save(gameplay);
        var saved = players.findByPlayerId(id).orElseThrow();
        assertThat(saved.lastLoginAt()).isEqualTo(login);
        assertThat(saved.cityLevel()).isEqualTo(2);
        assertThat(saved.version()).isEqualTo(stale.version() + 1);
        stale.touchLogin(login + 2);
        assertThatThrownBy(() -> players.save(stale)).isInstanceOf(IllegalStateException.class);
        assertThat(players.findByPlayerId(id).orElseThrow().lastLoginAt()).isEqualTo(login);
    }

    @ParameterizedTest
    @ValueSource(strings = {"memory", "mongo"})
    void concurrentLoginsClaimThePreviousWindowOnce(String kind) throws Exception {
        var players = store(kind);
        String id = "p-" + UUID.randomUUID();
        String device = "d-" + id;
        var initial = PlayerStoreContractTest.newSave(id, device);
        long start = initial.lastLoginAt();
        long login = start + 3_600_000L;
        assertThat(players.findAndTouchLoginByDeviceId(device, login)).isEmpty();
        assertThat(players.insertIfAbsent(initial)).isTrue();

        var ready = new CyclicBarrier(2);
        Callable<Long> request = () -> {
            ready.await(10, TimeUnit.SECONDS);
            return players.findAndTouchLoginByDeviceId(device, login).orElseThrow().lastLoginAt();
        };
        var pool = Executors.newFixedThreadPool(2);
        try {
            var results = pool.invokeAll(List.of(request, request), 20, TimeUnit.SECONDS);
            assertThat(List.of(results.get(0).get(), results.get(1).get()))
                    .containsExactlyInAnyOrder(start, login);
        } finally {
            pool.shutdownNow();
        }
        var prior = players.findAndTouchLoginByDeviceId(device, login - 1).orElseThrow();
        assertThat(prior.lastLoginAt()).isEqualTo(login);
        prior.setCityLevel(9);
        var saved = players.findByPlayerId(id).orElseThrow();
        assertThat(saved.cityLevel()).isEqualTo(initial.cityLevel());
        assertThat(saved.lastLoginAt()).isEqualTo(login);
        assertThat(saved.version()).isEqualTo(initial.version());
    }
}
