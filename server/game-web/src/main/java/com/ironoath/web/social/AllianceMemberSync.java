package com.ironoath.web.social;

import java.util.ArrayList;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

import com.ironoath.core.social.Alliance;
import com.ironoath.web.dto.generated.AllianceMember;
import com.ironoath.web.dto.generated.AllianceSyncReq;
import com.ironoath.web.dto.generated.AllianceSyncResp;

/**
 * 小队和玩家档案有各自的写入口，不能用联盟的业务版本判断成员行是否变化。
 * 每个联盟只保存当前展示行和发生变化时的游标对应关系。旧游标先映射回联盟版本，
 * 复用领域的退盟、重入和角色历史，再并入这期间展示值变过的行。
 */
public record AllianceMemberSync(long cursor, long allianceVersion, List<Row> rows, List<Revision> history) {
    private static final int HISTORY_LIMIT = 256;

    public record Row(AllianceMember member, long changedAt) {}
    public record Revision(long cursor, long allianceVersion) {}

    public AllianceMemberSync {
        rows = List.copyOf(rows);
        history = List.copyOf(history);
    }

    public static AllianceMemberSync refresh(AllianceMemberSync previous, long version, List<AllianceMember> members) {
        if (previous == null) {
            return new AllianceMemberSync(version, version,
                    members.stream().map(member -> new Row(member, version)).toList(), List.of());
        }
        Map<String, Row> byId = new LinkedHashMap<>();
        for (Row row : previous.rows) {
            byId.put(row.member.id(), row);
        }
        long cursor = Math.max(version, previous.cursor + 1);
        List<Row> rows = new ArrayList<>(members.size());
        for (AllianceMember member : members) {
            Row old = byId.get(member.id());
            rows.add(old != null && old.member.equals(member) ? old : new Row(member, cursor));
        }
        if (previous.allianceVersion == version && previous.rows.equals(rows)) {
            return previous;
        }
        List<Revision> history = new ArrayList<>(previous.history);
        history.add(new Revision(previous.cursor, previous.allianceVersion));
        if (history.size() > HISTORY_LIMIT) {
            history.remove(0);
        }
        return new AllianceMemberSync(cursor, version, rows, history);
    }

    public AllianceSyncResp response(Alliance alliance, AllianceSyncReq request, long now) {
        boolean unchanged = request.version() == cursor;
        List<AllianceMember> changed = new ArrayList<>();
        List<Integer> positions = new ArrayList<>();
        List<String> removed = List.of();
        if (!unchanged && request.wantMembers()) {
            // 首次请求、超窗和未知游标都按 0 取当前快照，避免错用联盟业务版本。
            long from = history.stream().filter(revision -> revision.cursor == request.version())
                    .mapToLong(Revision::allianceVersion).findFirst().orElse(0);
            Alliance.MemberDiff diff = alliance.memberDiff(from);
            var changedIds = new HashSet<>(diff.changed());
            removed = diff.removed();
            for (int i = 0; i < rows.size(); i++) {
                Row row = rows.get(i);
                if (row.changedAt > request.version() || changedIds.contains(row.member.id())) {
                    changed.add(row.member);
                    positions.add(i);
                }
            }
        }
        return new AllianceSyncResp(cursor, unchanged, changed, positions, removed,
                alliance.fund(), alliance.level(), alliance.memberCount(), "", now);
    }
}
