package com.ironoath.web.activity;

import static java.util.concurrent.TimeUnit.SECONDS;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.ironoath.common.json.JsonUtils;
import com.ironoath.common.time.TimeService;
import com.ironoath.config.ConfigRegistry;
import com.ironoath.config.cfg.ActivityCfg;
import com.ironoath.web.store.memory.InMemoryActivityRuleHistoryStore;

/** 真配置热更，时钟为夹具；全服、个人锚、无打开记录及有界CAS失败均可独立复验。 */
class ActivityRuleHistoryTest {
    private static final long OPEN=1_800_000_000_000L, DAY=86_400_000L;
    private ConfigRegistry configs;
    private Path configDirectory;
    private ObjectNode table;
    private TimeService time;
    private InMemoryActivityRuleHistoryStore store;
    private ActivityRuleHistory history;
    @BeforeEach void setup() throws Exception {
        Path root=Path.of("").toAbsolutePath();
        while (!Files.exists(root.resolve("contract/config/activity.json"))) root=root.getParent();
        configDirectory=root.resolve("contract/config");
        configs=ConfigRegistry.loadFromDirectory(configDirectory);
        table=(ObjectNode)JsonUtils.mapper().readTree(Files.readString(configDirectory.resolve("activity.json")));
        // 本组测试明确模拟v2旧服再热更，不能拿未来零金币表冒充旧承诺。
        try (var input=ActivityRuleHistory.class.getResourceAsStream("/migrations/activity-rules-v2.json")) {
            table.set("rows",JsonUtils.mapper().readTree(input));
        }
        configs.reload("activity",ActivityCfg.class,table.toString());
        time=mock(TimeService.class); when(time.serverNow()).thenReturn(OPEN+DAY);
        store=new InMemoryActivityRuleHistoryStore(); history=new ActivityRuleHistory(store,configs,time);
    }
    private void change(String id,long goal,long duration,long at) {
        change(configs,id,goal,duration,at);
    }
    private void change(ConfigRegistry target,String id,long goal,long duration,long at) {
        when(time.serverNow()).thenReturn(at);
        for (var node:table.withArray("rows")) if (node.get("id").asText().equals(id)) {
            ((ObjectNode)node).put("conditionValue",goal).put("durationDays",duration);
        }
        target.reload("activity",ActivityCfg.class,table.toString());
    }
    private ConfigRegistry anotherRegistry() {
        var peer=ConfigRegistry.loadFromDirectory(configDirectory);
        peer.reload("activity",ActivityCfg.class,table.toString());
        return peer;
    }
    @Test void slowRepositoryReadDoesNotSerializePlayerSnapshots() throws Exception {
        var paused=new PausedLoadStore(store);
        var reader=new ActivityRuleHistory(paused,configs,time);
        paused.pauseNextLoad();
        var pool=Executors.newFixedThreadPool(2);
        try {
            var first=pool.submit(reader::snapshot);
            assertThat(paused.loaded.await(5,SECONDS)).isTrue();
            var second=pool.submit(reader::snapshot);
            assertThat(second.get(5,SECONDS).revisions()).isEqualTo(store.load());
            assertThat(first.isDone()).isFalse();
            paused.release.countDown();
            assertThat(first.get(5,SECONDS).revisions()).isEqualTo(store.load());
            assertThat(paused.loads.get()).isEqualTo(2);
        } finally {
            paused.release.countDown();
            pool.shutdownNow();
            assertThat(pool.awaitTermination(5,SECONDS)).isTrue();
        }
    }
    @Test void snapshotRetriesRepositoryReadWhenReloadCommitsDuringIt() throws Exception {
        var paused=new PausedLoadStore(store);
        var reader=new ActivityRuleHistory(paused,configs,time);
        paused.pauseNextLoad();
        var pool=Executors.newFixedThreadPool(2);
        try {
            var first=pool.submit(reader::snapshot);
            assertThat(paused.loaded.await(5,SECONDS)).isTrue();
            pool.submit(() -> change("activity_monster_hunt",80,1,OPEN+DAY)).get(5,SECONDS);
            assertThat(configs.get(ActivityCfg.class,"activity_monster_hunt").conditionValue()).isEqualTo(80);
            paused.release.countDown();
            var result=first.get(5,SECONDS);
            assertThat(result.revisions()).isEqualTo(store.load()).hasSize(2);
            assertThat(result.resolve("activity_monster_hunt",OPEN+3*DAY,OPEN,OPEN).def().goalValue()).isEqualTo(80);
            assertThat(paused.loads.get()).isEqualTo(3);
        } finally {
            paused.release.countDown();
            pool.shutdownNow();
            assertThat(pool.awaitTermination(5,SECONDS)).isTrue();
        }
    }
    @Test void identicalHistoryGuardStillInvalidatesAnOlderInFlightRead() throws Exception {
        var peer=anotherRegistry();
        new ActivityRuleHistory(store,peer,time);
        var paused=new PausedLoadStore(store);
        var reader=new ActivityRuleHistory(paused,configs,time);
        paused.pauseNextLoad();
        var pool=Executors.newFixedThreadPool(2);
        try {
            var first=pool.submit(reader::snapshot);
            assertThat(paused.loaded.await(5,SECONDS)).isTrue();
            pool.submit(() -> {
                change(peer,"activity_monster_hunt",80,1,OPEN+DAY);
                configs.reload("activity",ActivityCfg.class,table.toString());
            }).get(5,SECONDS);
            assertThat(store.load()).hasSize(2);
            assertThat(configs.get(ActivityCfg.class,"activity_monster_hunt").conditionValue()).isEqualTo(80);
            paused.release.countDown();
            var result=first.get(5,SECONDS);
            assertThat(result.revisions()).isEqualTo(store.load());
            assertThat(result.resolve("activity_monster_hunt",OPEN+3*DAY,OPEN,OPEN).def().goalValue()).isEqualTo(80);
            assertThat(paused.loads.get()).isEqualTo(3);
        } finally {
            paused.release.countDown();
            pool.shutdownNow();
            assertThat(pool.awaitTermination(5,SECONDS)).isTrue();
        }
    }
    @Test void replacedCommitGuardInvalidatesAnOlderInFlightRead() throws Exception {
        var paused=new PausedLoadStore(store);
        var reader=new ActivityRuleHistory(paused,configs,time);
        paused.pauseNextLoad();
        var pool=Executors.newFixedThreadPool(2);
        try {
            var first=pool.submit(reader::snapshot);
            assertThat(paused.loaded.await(5,SECONDS)).isTrue();
            pool.submit(() -> {
                new ActivityRuleHistory(store,configs,time);
                change("activity_monster_hunt",80,1,OPEN+DAY);
            }).get(5,SECONDS);
            assertThat(configs.get(ActivityCfg.class,"activity_monster_hunt").conditionValue()).isEqualTo(80);
            paused.release.countDown();
            var result=first.get(5,SECONDS);
            assertThat(result.revisions()).isEqualTo(store.load()).hasSize(2);
            assertThat(result.resolve("activity_monster_hunt",OPEN+3*DAY,OPEN,OPEN).def().goalValue()).isEqualTo(80);
            assertThat(paused.loads.get()).isEqualTo(2);
        } finally {
            paused.release.countDown();
            pool.shutdownNow();
            assertThat(pool.awaitTermination(5,SECONDS)).isTrue();
        }
    }
    @Test void nextSnapshotReadsHistoryPersistedByAnotherInstance() {
        var peer=anotherRegistry();
        new ActivityRuleHistory(store,peer,time);
        var before=history.snapshot();
        change(peer,"activity_monster_hunt",80,1,OPEN+DAY);
        assertThat(configs.get(ActivityCfg.class,"activity_monster_hunt").conditionValue()).isEqualTo(50);
        var after=history.snapshot();
        assertThat(before.revisions()).hasSize(1);
        assertThat(after.revisions()).isEqualTo(store.load()).hasSize(2);
        assertThat(after.resolve("activity_monster_hunt",OPEN+3*DAY,OPEN,OPEN).def().goalValue()).isEqualTo(80);
    }
    @Test void laterActivityVetoDoesNotPersistRejectedRevision() {
        var before=store.load();
        var failure=new IllegalStateException("activity candidate rejected by later guard");
        configs.addReloadGuard("activity","late-veto",candidate->{throw failure;});
        assertThatThrownBy(()->change("activity_monster_hunt",80,1,OPEN+DAY)).isSameAs(failure);
        assertThat(configs.get(ActivityCfg.class,"activity_monster_hunt").conditionValue()).isEqualTo(50);
        assertThat(store.load()).isEqualTo(before);
        assertThat(history.resolve("activity_monster_hunt",OPEN+3*DAY,OPEN,OPEN).def().goalValue()).isEqualTo(50);
    }
    @Test void laterTableVetoDoesNotPersistRejectedBatchRevision(@TempDir Path rejected) throws Exception {
        try(var files=Files.list(configDirectory)) {
            for(var file:files.filter(path->path.getFileName().toString().endsWith(".json")).toList())
                Files.copy(file,rejected.resolve(file.getFileName()));
        }
        for(var node:table.withArray("rows")) if(node.get("id").asText().equals("activity_monster_hunt"))
            ((ObjectNode)node).put("conditionValue",80).put("durationDays",1);
        Files.writeString(rejected.resolve("activity.json"),table.toString());
        var before=store.load();
        var failure=new IllegalStateException("batch candidate rejected by another table guard");
        configs.addReloadGuard("notice","late-veto",candidate->{throw failure;});
        assertThatThrownBy(()->configs.reloadAllFromDirectory(rejected)).isSameAs(failure);
        assertThat(configs.get(ActivityCfg.class,"activity_monster_hunt").conditionValue()).isEqualTo(50);
        assertThat(store.load()).isEqualTo(before);
        assertThat(history.resolve("activity_monster_hunt",OPEN+3*DAY,OPEN,OPEN).def().goalValue()).isEqualTo(50);
    }
    private static final class PausedLoadStore implements ActivityRuleHistoryStore {
        private final ActivityRuleHistoryStore delegate;
        private final AtomicBoolean pauseNext=new AtomicBoolean();
        private final AtomicInteger loads=new AtomicInteger();
        private final CountDownLatch loaded=new CountDownLatch(1),release=new CountDownLatch(1);
        private PausedLoadStore(ActivityRuleHistoryStore delegate) { this.delegate=delegate; }
        private void pauseNextLoad() { loads.set(0); pauseNext.set(true); }
        @Override public List<Revision> load() {
            List<Revision> snapshot=delegate.load();
            loads.incrementAndGet();
            if (pauseNext.compareAndSet(true,false)) {
                loaded.countDown();
                try {
                    if (!release.await(10,SECONDS)) throw new AssertionError("活动规则慢读未释放");
                } catch (InterruptedException e) {
                    Thread.currentThread().interrupt();
                    throw new AssertionError("活动规则慢读被中断",e);
                }
            }
            return snapshot;
        }
        @Override public boolean saveIfVersion(int version,List<Revision> next) {
            return delegate.saveIfVersion(version,next);
        }
    }
    @Test void wholeServerWindowKeepsOldRulesEvenForLateNewPlayer() {
        change("activity_monster_hunt",80,1,OPEN+DAY);
        var old=history.resolve("activity_monster_hunt",OPEN+2*DAY,OPEN,OPEN+2*DAY);
        assertThat(old.def().goalValue()).isEqualTo(50);
        assertThat(old.startAt()).isEqualTo(OPEN);
        assertThat(old.endAt()).isEqualTo(OPEN+3*DAY);
        var next=history.resolve("activity_monster_hunt",OPEN+3*DAY,OPEN,OPEN+2*DAY);
        assertThat(next.def().goalValue()).isEqualTo(80);
        assertThat(next.startAt()).isEqualTo(OPEN+3*DAY);
    }
    @Test void developmentFallbackUsesEachPlayersOpenWindow() {
        change("activity_monster_hunt",80,1,OPEN+DAY);
        assertThat(history.resolve("activity_monster_hunt",OPEN+2*DAY,OPEN,OPEN).def().goalValue()).isEqualTo(50);
        assertThat(history.resolve("activity_monster_hunt",OPEN+2*DAY,OPEN+2*DAY,OPEN+2*DAY).def().goalValue()).isEqualTo(80);
    }
    @Test void multipleRevisionsBeforeDeadlineChangeFutureWindowOnly() {
        change("activity_monster_hunt",80,1,OPEN+DAY);
        change("activity_monster_hunt",90,2,OPEN+2*DAY);
        assertThat(history.resolve("activity_monster_hunt",OPEN+2*DAY,OPEN,OPEN).def().goalValue()).isEqualTo(50);
        var next=history.resolve("activity_monster_hunt",OPEN+3*DAY,OPEN,OPEN);
        assertThat(next.def().goalValue()).isEqualTo(90);
        assertThat(next.endAt()).isEqualTo(OPEN+5*DAY);
    }
    @Test void unchangedRowsDoNotShiftTheirExistingCalendar() {
        change("activity_monster_hunt",80,1,OPEN+DAY);
        var help=history.resolve("activity_squad_help",OPEN+10*DAY,OPEN,OPEN);
        assertThat(help.startAt()).isEqualTo(OPEN+7*DAY);
        assertThat(help.endAt()).isEqualTo(OPEN+14*DAY);
    }
    @Test void restartKeepsHistoryAndDoesNotRecaptureIdenticalConfig() {
        change("activity_monster_hunt",80,1,OPEN+DAY);
        var restart=new ActivityRuleHistory(store,configs,time);
        assertThat(store.load()).hasSize(2);
        assertThat(restart.resolve("activity_monster_hunt",OPEN+2*DAY,OPEN,OPEN).def().goalValue()).isEqualTo(50);
    }
    @Test void failedHistoryPersistenceRejectsConfigCommit() {
        var attempts=new AtomicInteger();
        var before=store.load();
        var failing=new ActivityRuleHistoryStore() {
            public List<Revision> load() { return store.load(); }
            public boolean saveIfVersion(int version,List<Revision> next) { attempts.incrementAndGet();return false; }
        };
        new ActivityRuleHistory(failing,configs,time);
        assertThatThrownBy(() -> change("activity_monster_hunt",80,1,OPEN+DAY)).isInstanceOf(IllegalStateException.class);
        assertThat(configs.get(ActivityCfg.class,"activity_monster_hunt").conditionValue()).isEqualTo(50);
        assertThat(store.load()).isEqualTo(before);
        assertThat(attempts.get()).isEqualTo(3);
    }
    @Test void firstUpgradeWithAlreadyChangedConfigSeedsOldRulesForUnopenedPlayers() {
        change("activity_monster_hunt",80,1,OPEN+DAY);
        var coldStore=new InMemoryActivityRuleHistoryStore();
        var cold=new ActivityRuleHistory(coldStore,configs,time);
        assertThat(coldStore.load()).hasSize(2);
        assertThat(cold.resolve("activity_monster_hunt",OPEN+2*DAY,OPEN,OPEN).def().goalValue()).isEqualTo(50);
        assertThat(cold.resolve("activity_monster_hunt",OPEN+2*DAY,OPEN+2*DAY,OPEN+2*DAY).def().goalValue()).isEqualTo(80);
    }
}
