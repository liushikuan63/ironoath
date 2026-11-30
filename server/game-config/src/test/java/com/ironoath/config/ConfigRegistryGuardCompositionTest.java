package com.ironoath.config;

import com.ironoath.config.cfg.UnitCfg;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import java.nio.file.*;
import java.util.*;
import static org.assertj.core.api.Assertions.*;

/** 同表守卫是多个持久承诺，注册者后到不能移除先到的保护。 */
class ConfigRegistryGuardCompositionTest {
    private Path directory(){
        for(Path root=Path.of("").toAbsolutePath();root!=null;root=root.getParent())if(Files.isDirectory(root.resolve("contract/config")))return root.resolve("contract/config");
        throw new IllegalStateException("config root missing");
    }
    private String candidate()throws Exception{
        var mapper=new com.fasterxml.jackson.databind.ObjectMapper();var root=mapper.readTree(Files.readString(directory().resolve("unit.json")));
        ((com.fasterxml.jackson.databind.node.ObjectNode)root.get("rows").get(0)).put("name","守卫候选兵");return root.toString();
    }
    @Test void allRegisteredGuardsObserveSameCandidateInOrderBeforePublication()throws Exception{
        var live=ConfigRegistry.loadFromDirectory(directory());var seen=new ArrayList<String>();String before=live.all(UnitCfg.class).get(0).name();
        live.addReloadGuard("unit","first",c->{assertThat(live.all(UnitCfg.class).get(0).name()).isEqualTo(before);seen.add("first:"+c.all(UnitCfg.class).get(0).name());});
        live.addReloadGuard("unit","second",c->{assertThat(live.all(UnitCfg.class).get(0).name()).isEqualTo(before);seen.add("second:"+c.all(UnitCfg.class).get(0).name());});
        live.reload("unit",UnitCfg.class,candidate());
        assertThat(seen).containsExactly("first:守卫候选兵","second:守卫候选兵");assertThat(live.all(UnitCfg.class).get(0).name()).isEqualTo("守卫候选兵");
    }
    @Test void laterVetoPreservesOldPublishedTableAndOriginalFailure()throws Exception{
        var live=ConfigRegistry.loadFromDirectory(directory());var before=live.all(UnitCfg.class);var seen=new ArrayList<String>();var failure=new IllegalStateException("owned second guard veto");
        live.addReloadGuard("unit","first",c->seen.add("first"));live.addReloadGuard("unit","second",c->{seen.add("second");throw failure;});live.addReloadGuard("unit","third",c->seen.add("third"));
        String json=candidate();assertThatThrownBy(()->live.reload("unit",UnitCfg.class,json)).isSameAs(failure);
        assertThat(seen).containsExactly("first","second");assertThat(live.all(UnitCfg.class)).isEqualTo(before);
    }
    @Test void durableCommitRunsAfterEveryValidatorBeforePublication()throws Exception{
        var live=ConfigRegistry.loadFromDirectory(directory());var before=live.all(UnitCfg.class);var seen=new ArrayList<String>();
        live.addReloadCommitGuard("unit",c->{
            assertThat(live.all(UnitCfg.class)).isEqualTo(before);
            assertThat(c.all(UnitCfg.class).get(0).name()).isEqualTo("守卫候选兵");seen.add("commit");
        });
        live.addReloadGuard("unit","first",c->seen.add("first"));
        live.addReloadGuard("unit","second",c->seen.add("second"));
        live.reload("unit",UnitCfg.class,candidate());
        assertThat(seen).containsExactly("first","second","commit");
        assertThat(live.all(UnitCfg.class).get(0).name()).isEqualTo("守卫候选兵");
    }
    @Test void wholeReloadValidatesOtherTablesBeforeDurableCommit(@TempDir Path next)throws Exception{
        try(var files=Files.list(directory())){
            for(var file:files.filter(path->path.getFileName().toString().endsWith(".json")).toList())
                Files.copy(file,next.resolve(file.getFileName()));
        }
        Files.writeString(next.resolve("unit.json"),candidate());
        var live=ConfigRegistry.loadFromDirectory(directory());var before=live.all(UnitCfg.class);var seen=new ArrayList<String>();
        live.addReloadCommitGuard("unit",c->{
            assertThat(live.all(UnitCfg.class)).isEqualTo(before);
            assertThat(c.all(UnitCfg.class).get(0).name()).isEqualTo("守卫候选兵");seen.add("commit");
        });
        live.addReloadGuard("unit","unit-validator",c->seen.add("unit"));
        live.addReloadGuard("notice","notice-validator",c->seen.add("notice"));
        live.reloadAllFromDirectory(next);
        assertThat(seen).containsExactly("unit","notice","commit");
        assertThat(live.all(UnitCfg.class).get(0).name()).isEqualTo("守卫候选兵");
    }
    @Test void durableCommitFailureKeepsPublishedStateAndOriginalException()throws Exception{
        var live=ConfigRegistry.loadFromDirectory(directory());var before=live.all(UnitCfg.class);var raw=live.rawTable("unit");
        var failure=new IllegalStateException("owned durable write rejected");
        live.addReloadCommitGuard("unit",c->{throw failure;});
        String json=candidate();assertThatThrownBy(()->live.reload("unit",UnitCfg.class,json)).isSameAs(failure);
        assertThat(live.all(UnitCfg.class)).isEqualTo(before);assertThat(live.rawTable("unit")).isSameAs(raw);
    }
    @Test void sameTableCommitterCanBeReplacedButAnotherWriterIsRejected()throws Exception{
        var live=ConfigRegistry.loadFromDirectory(directory());var seen=new ArrayList<String>();
        live.addReloadCommitGuard("unit",c->{throw new IllegalStateException("superseded committer");});
        live.addReloadCommitGuard("unit",c->seen.add("replacement"));
        assertThatThrownBy(()->live.addReloadCommitGuard("notice",c->seen.add("second-writer")))
                .isInstanceOf(IllegalStateException.class).hasMessage("只允许一张配置表注册持久提交守卫");
        live.reload("unit",UnitCfg.class,candidate());assertThat(seen).containsExactly("replacement");
    }
    @Test void unrelatedTableReloadDoesNotRunDurableCommitter()throws Exception{
        var live=ConfigRegistry.loadFromDirectory(directory());
        live.addReloadCommitGuard("notice",c->{throw new IllegalStateException("unrelated durable writer ran");});
        live.reload("unit",UnitCfg.class,candidate());
        assertThat(live.all(UnitCfg.class).get(0).name()).isEqualTo("守卫候选兵");
    }
    @Test void legacyAndSameIdentityReplacementRetainOtherNamedGuards()throws Exception{
        var live=ConfigRegistry.loadFromDirectory(directory());var seen=new ArrayList<String>();
        live.addReloadGuard("unit","named",c->{throw new IllegalStateException("superseded named instance");});
        live.addReloadGuard("unit","named",c->seen.add("named"));
        live.addReloadGuard("unit",c->{throw new IllegalStateException("superseded legacy instance");});
        live.addReloadGuard("unit",c->seen.add("latest-legacy"));
        live.reload("unit",UnitCfg.class,candidate());assertThat(seen).containsExactly("named","latest-legacy");
    }
}
