package com.ironoath.web.store.mongo;

import static org.assertj.core.api.Assertions.*;
import static org.mockito.Mockito.*;
import java.util.concurrent.CyclicBarrier;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import org.bson.Document;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.data.mongodb.core.MongoTemplate;
import org.springframework.data.mongodb.core.query.Query;
import com.ironoath.core.march.MarchRepository;
import com.ironoath.web.store.memory.InMemoryWorldStore;
import com.ironoath.core.world.Coord;

class WorldCityIdentityQueryTest {
    @Test void mongoIdsNeverLoadCoordinateDocuments() {
        MongoTemplate mongo=mock(MongoTemplate.class);
        var store=new MongoWorldStore(mongo,mock(MarchRepository.class),16);
        assertThat(store.cityPlayerIds()).isEmpty();
        verify(mongo,never()).findAll(WorldCityDocument.class,WorldCityDocument.COLLECTION);
        ArgumentCaptor<Query> query=ArgumentCaptor.forClass(Query.class);
        verify(mongo).find(query.capture(),any(),eq(WorldCityDocument.COLLECTION));
        assertThat(query.getValue().getFieldsObject()).isEqualTo(new Document("_id",1));
        assertThat(query.getValue().getQueryObject()).isEmpty();
        verifyNoMoreInteractions(mongo);
    }
    @Test void mongoIdentityFailuresAreNotCachedOrConvertedToEmptySets() {
        MongoTemplate mongo=mock(MongoTemplate.class);
        doThrow(new IllegalStateException("city ids unavailable")).when(mongo)
                .find(any(Query.class),any(),eq(WorldCityDocument.COLLECTION));
        var store=new MongoWorldStore(mongo,mock(MarchRepository.class),16);
        assertThatThrownBy(store::cityPlayerIds).hasMessage("city ids unavailable");
    }
    @Test void memoryIdentityReadDoesNotCopyCoordinates() {
        var store=spy(new InMemoryWorldStore(mock(MarchRepository.class),16));
        store.placeCity("owner",Coord.of(1,1));
        assertThat(store.cityPlayerIds()).containsExactly("owner");
        verify(store,never()).allCities();
    }

    @Test
    void cityRadiusQueriesOnlyPositionsInTheBoundingBox() {
        MongoTemplate mongo = mock(MongoTemplate.class);
        var store = new MongoWorldStore(mongo, mock(MarchRepository.class), 16);
        when(mongo.find(any(Query.class), eq(WorldCityDocument.class), eq(WorldCityDocument.COLLECTION)))
                .thenReturn(java.util.List.of(new WorldCityDocument("edge", null, 7, 6),
                        new WorldCityDocument("corner", null, 7, 7)));
        assertThat(store.citiesWithin(Coord.of(5, 5), 3)).containsOnlyKeys("edge");
        ArgumentCaptor<Query> query = ArgumentCaptor.forClass(Query.class);
        verify(mongo).find(query.capture(), eq(WorldCityDocument.class), eq(WorldCityDocument.COLLECTION));
        assertThat(query.getValue().getQueryObject()).isEqualTo(new Document("x",
                new Document("$gte", 2).append("$lte", 8)).append("y", new Document("$gte", 2L).append("$lte", 8L)));
        assertThat(query.getValue().getFieldsObject()).isEqualTo(new Document("_id", 1).append("x", 1).append("y", 1));
        assertThat(query.getValue().isLimited()).isFalse();
        verifyNoMoreInteractions(mongo);
    }

    @Test
    void radiusSnapshotSeesOnePositionDuringConcurrentMoves() throws Exception {
        var store = new InMemoryWorldStore(mock(MarchRepository.class), 16);
        Coord left = Coord.of(1, 2);
        Coord right = Coord.of(3, 2);
        Coord middle = Coord.of(2, 2);
        assertThat(store.placeCity("mover", left)).isTrue();
        var ready = new CyclicBarrier(2);
        var executor = Executors.newSingleThreadExecutor();
        try {
            var moves = executor.submit(() -> {
                ready.await(5, TimeUnit.SECONDS);
                for (int i = 0; i < 1000; i++) {
                    assertThat(store.moveCity("mover", i % 2 == 0 ? right : left)).isTrue();
                }
                return true;
            });
            ready.await(5, TimeUnit.SECONDS);
            for (int i = 0; i < 1000; i++) {
                var snapshot = store.citiesWithin(middle, 1);
                assertThat(snapshot).containsOnlyKeys("mover");
                assertThat(snapshot.get("mover")).isIn(left, right);
            }
            assertThat(moves.get(10, TimeUnit.SECONDS)).isTrue();
            assertThat(store.cityAt(left)).contains("mover");
            assertThat(store.cityAt(right)).isEmpty();
        } finally {
            executor.shutdownNow();
        }
    }
}
