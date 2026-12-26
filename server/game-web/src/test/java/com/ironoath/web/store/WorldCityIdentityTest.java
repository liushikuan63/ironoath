package com.ironoath.web.store;

import static org.assertj.core.api.Assertions.*;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.spy;
import static org.mockito.Mockito.verify;
import java.util.List;
import java.util.Map;
import java.util.Set;
import org.bson.Document;
import org.bson.types.ObjectId;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;
import com.ironoath.core.world.Coord;
import com.ironoath.core.world.WorldRepository;
import com.ironoath.web.store.memory.InMemoryWorldStore;
import com.ironoath.web.store.memory.InMemoryMarchStore;
import com.ironoath.web.store.mongo.MongoWorldStore;
import com.ironoath.web.store.mongo.WorldCityDocument;

class WorldCityIdentityTest {
    static TestMongo db;
    @BeforeAll static void open(){db=TestMongo.tryOpen();assertThat(db).as("真实Mongo必须可用").isNotNull();}
    @AfterAll static void close(){if(db!=null)db.close();}
    private MongoWorldStore mongo(){return new MongoWorldStore(db.template(),new InMemoryMarchStore(16),16);}
    private void clear(WorldRepository store){
        if(store instanceof InMemoryWorldStore memory)memory.clear();
        else ((MongoWorldStore)store).clear();
    }

    @Test void idsAreImmutableSnapshotsAndSeePeerPlacementsMovesAndClear() {
        for(WorldRepository store:List.of(new InMemoryWorldStore(new InMemoryMarchStore(16),16),mongo())) {
            clear(store);WorldRepository peer=store instanceof MongoWorldStore?mongo():store;
            assertThat(store.cityPlayerIds()).isEmpty();
            assertThat(store.placeCity("first",Coord.of(1,1))).isTrue();
            Set<String> first=store.cityPlayerIds();assertThat(first).containsExactly("first");
            assertThatThrownBy(()->first.add("intruder")).isInstanceOf(UnsupportedOperationException.class);
            assertThat(peer.placeCity("second",Coord.of(2,2))).isTrue();
            assertThat(store.cityPlayerIds()).containsExactlyInAnyOrder("first","second");
            assertThat(first).containsExactly("first");
            assertThat(peer.moveCity("first",Coord.of(3,3))).isTrue();
            assertThat(store.cityPlayerIds()).isEqualTo(store.allCities().keySet());
            clear(peer);assertThat(store.cityPlayerIds()).isEmpty();assertThat(first).containsExactly("first");
        }
    }
    @Test void projectionPreservesTheExistingFullMapIdConversionAndDeduplication() {
        var store=mongo();store.clear();String lower="507f1f77bcf86cd799439012",upper=lower.toUpperCase();
        db.template().getCollection(WorldCityDocument.COLLECTION).insertMany(List.of(
                city(new ObjectId(lower),1),city(lower,2),city(upper,3),city("P-normal",4)));
        assertThat(store.allCities()).hasSize(3);
        assertThat(store.cityPlayerIds()).isEqualTo(store.allCities().keySet()).containsExactlyInAnyOrder(lower,upper,"P-normal");
    }
    private Document city(Object id,int x){return new Document("_id",id).append("coordKey",Coord.of(x,1).storageKey()).append("x",(long)x).append("y",1L);}

    @Test
    void cityRadiusReturnsImmutableDiamondsAcrossMovesAndClear() {
        for (WorldRepository store : List.of(new InMemoryWorldStore(new InMemoryMarchStore(16), 16), mongo())) {
            clear(store);
            WorldRepository peer = store instanceof MongoWorldStore ? mongo() : store;
            Coord center = Coord.of(0, 0);
            Coord edge = Coord.of(4, 3);
            assertThat(peer.placeCity("home", center)).isTrue();
            assertThat(peer.placeCity("edge", edge)).isTrue();
            assertThat(peer.placeCity("outside", Coord.of(4, 4))).isTrue();
            assertThat(peer.placeCity("far", Coord.of(Integer.MAX_VALUE, Integer.MAX_VALUE))).isTrue();
            assertThat(store.citiesWithin(center, 0)).containsOnlyKeys("home");
            var snapshot = store.citiesWithin(center, 7);
            assertThat(snapshot).isEqualTo(Map.of("home", center, "edge", edge));
            assertThatThrownBy(snapshot::clear).isInstanceOf(UnsupportedOperationException.class);
            assertThat(peer.moveCity("edge", Coord.of(4, 4))).isFalse();
            assertThat(peer.moveCity("edge", Coord.of(8, 0))).isTrue();
            assertThat(peer.cityAt(edge)).isEmpty();
            assertThat(peer.moveCity("outside", edge)).isTrue();
            assertThat(store.citiesWithin(center, 7)).isEqualTo(Map.of("home", center, "outside", edge));
            assertThat(store.citiesWithin(center, Integer.MAX_VALUE)).doesNotContainKey("far");
            assertThat(store.citiesWithin(Coord.of(Integer.MAX_VALUE, Integer.MAX_VALUE), 1)).containsOnlyKeys("far");
            assertThatThrownBy(() -> store.citiesWithin(center, -1)).isInstanceOf(IllegalArgumentException.class);
            assertThatThrownBy(() -> store.citiesWithin(null, 1)).isInstanceOf(IllegalArgumentException.class);
            clear(peer);
            assertThat(store.citiesWithin(center, 7)).isEmpty();
            assertThat(snapshot).containsEntry("edge", edge);
        }
    }

    @Test
    void cityRadiusDeduplicatesLegacyIdsBeforeApplyingBounds() {
        var store = mongo();
        store.clear();
        String lower = "507f1f77bcf86cd799439012";
        db.template().getCollection(WorldCityDocument.COLLECTION).insertMany(List.of(
                city(new ObjectId(lower), 11), city(lower, 41), city(lower.toUpperCase(), 12), city("P-normal", 10)));
        var original = store.allCities();
        assertThat(original).hasSize(3);
        for (int x : List.of(11, 41)) {
            Coord center = Coord.of(x, 1);
            Map<String, Coord> expected = new java.util.HashMap<>(original);
            expected.values().removeIf(position -> position.distanceTo(center) > 2);
            assertThat(store.citiesWithin(center, 2)).isEqualTo(expected);
        }
        assertThat(store.citiesWithin(Coord.of(10, 1), 50)).isEqualTo(original);
    }

    @Test
    void uppercaseCityIdIsDistinctFromAnObjectIdOutsideTheRange() {
        var store = spy(mongo());
        store.clear();
        String upper = "507F1F77BCF86CD799439012";
        db.template().getCollection(WorldCityDocument.COLLECTION).insertMany(List.of(
                city(new ObjectId(upper), 41), city(upper, 11)));
        Coord center = Coord.of(11, 1);
        assertThat(store.citiesWithin(center, 1)).isEqualTo(Map.of(upper, center));
        verify(store, never()).allCities();
    }
}
