package cn.wfxxkj.teacher.chat;

import android.content.Context;
import android.text.TextUtils;
import android.view.Gravity;
import android.view.View;
import android.widget.LinearLayout;
import android.widget.Switch;
import android.widget.TextView;

import org.json.JSONObject;

import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Set;

import cn.wfxxkj.teacher.core.R;
import cn.wfxxkj.teacher.core.nav.Action;
import cn.wfxxkj.teacher.core.nav.Screen;
import cn.wfxxkj.teacher.core.net.Json;
import cn.wfxxkj.teacher.core.ui.Dialogs;
import cn.wfxxkj.teacher.core.ui.Option;
import cn.wfxxkj.teacher.core.ui.Palette;
import cn.wfxxkj.teacher.core.ui.Tone;
import cn.wfxxkj.teacher.core.ui.V;

/** 成员与设置：改群名、置顶、免打扰、成员（邀请、移出、设管理员）、解散；私聊显示对方资料 */
final class ChatInfoScreen extends Screen implements ChatCenter.Listener {
    private final long convId;
    private JSONObject conv;
    private LinearLayout page;

    ChatInfoScreen(long convId) {
        this.convId = convId;
    }

    @Override
    public String title() {
        return conv != null && "direct".equals(conv.optString("kind")) ? "聊天设置" : "成员与设置";
    }

    @Override
    protected View onCreateView(Context c) {
        page = V.page(c);
        ChatCenter.addListener(this);
        return V.scroll(c, page);
    }

    @Override
    protected void onFirstShow() {
        load();
    }

    @Override
    protected void onDestroy() {
        ChatCenter.removeListener(this);
    }

    @Override
    public void onEvent(String type, JSONObject d) {
        if (d.optLong("conv_id") != convId) return;
        if ("conv".equals(type)) {
            if ("gone".equals(d.optString("what"))) finish();
            else load();
        } else if ("me".equals(type) && !d.has("hide")) {
            load();
        }
    }

    private void load() {
        run(() -> ChatApi.conv(convId), d -> {
            conv = d;
            invalidateChrome();
            render();
        });
    }

    private String role() {
        return conv.optString("role");
    }

    private boolean manager() {
        return "owner".equals(role()) || "admin".equals(role());
    }

    private void render() {
        Context c = ctx();
        page.removeAllViews();
        String kind = conv.optString("kind");
        boolean direct = "direct".equals(kind);

        LinearLayout basic = V.card(c);
        if (direct) {
            JSONObject peer = null;
            for (JSONObject u : Json.list(conv.optJSONArray("members")))
                if (u.optLong("id") != session().userId()) peer = u;
            if (peer != null) {
                LinearLayout head = V.hbox(c);
                head.setGravity(Gravity.CENTER_VERTICAL);
                Avatar av = new Avatar(c, 56);
                av.bind(peer.optString("name"), peer.optString("avatar"), "user");
                head.addView(av);
                LinearLayout t = V.vbox(c);
                t.addView(V.bold(V.text(c, peer.optString("name"), V.H3)));
                t.addView(V.text(c, peer.optString("username"), V.CAPTION));
                V.addStart(head, t, 14);
                basic.addView(head);
                if (!TextUtils.isEmpty(peer.optString("bio"))) V.addTop(basic, V.text(c, peer.optString("bio"), V.BODY2), 10);
            }
        } else {
            basic.addView(V.row(c, 0, Tone.NEUTRAL, "名称", null, conv.optString("name"),
                    manager() ? (View.OnClickListener) v -> rename() : null));
            basic.addView(V.row(c, 0, Tone.NEUTRAL, "类型", null, "channel".equals(kind) ? "只读频道（只有群主和管理员能发言）" : "群聊", null));
        }
        page.addView(basic, V.matchWrap());

        LinearLayout prefs = V.card(c);
        prefs.addView(toggle(c, "置顶会话", conv.optBoolean("pinned"), "pinned"));
        prefs.addView(toggle(c, "消息免打扰", conv.optBoolean("muted"), "muted"));
        V.addTop(page, prefs, 12);

        if (!direct) {
            boolean canInvite = "group".equals(kind) || manager();
            List<JSONObject> members = Json.list(conv.optJSONArray("members"));
            LinearLayout box = V.section(c, "成员（" + members.size() + "）", canInvite ? "邀请" : null,
                    canInvite ? (View.OnClickListener) v -> invite() : null);
            for (final JSONObject u : members) box.addView(memberRow(c, u));
            V.addTop(page, box, 12);
            if ("owner".equals(role())) {
                TextView dis = V.button(c, "解散" + ("channel".equals(kind) ? "频道" : "群聊"), V.BTN_DANGER_TONAL, v -> dissolve());
                V.addTop(page, dis, 20);
            }
        }
    }

    private View toggle(Context c, String label, boolean on, final String key) {
        LinearLayout row = V.hbox(c);
        row.setGravity(Gravity.CENTER_VERTICAL);
        V.pad(row, 0, 6, 0, 6);
        row.addView(V.text(c, label, V.BODY), V.fill());
        Switch sw = new Switch(c);
        sw.setChecked(on);
        sw.setOnCheckedChangeListener((b, checked) -> run(() -> {
            ChatApi.setMine(convId, key, checked);
            return true;
        }, r -> ChatCenter.refreshUnreadAsync()));
        row.addView(sw);
        return row;
    }

    private View memberRow(Context c, final JSONObject u) {
        Palette p = Palette.of(c);
        LinearLayout row = V.hbox(c);
        row.setGravity(Gravity.CENTER_VERTICAL);
        V.pad(row, 0, 8, 0, 8);
        Avatar av = new Avatar(c, 36);
        av.bind(u.optString("name"), u.optString("avatar"), "user");
        row.addView(av);
        boolean me = u.optLong("id") == session().userId();
        TextView n = V.oneLine(V.text(c, u.optString("name") + (me ? "（我）" : ""), V.BODY));
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(0, V.WRAP, 1f);
        lp.leftMargin = dp(12);
        row.addView(n, lp);
        String r = u.optString("role");
        if ("owner".equals(r)) row.addView(V.tag(c, "群主", Tone.WARNING));
        else if ("admin".equals(r)) row.addView(V.tag(c, "管理员", Tone.PRIMARY));
        if (!me && manager() && !"owner".equals(r) && ("owner".equals(role()) || "member".equals(r))) {
            V.clickable(row, 8, v -> memberActions(u));
        }
        n.setTextColor(p.text);
        return row;
    }

    private void memberActions(final JSONObject u) {
        final long uid = u.optLong("id");
        List<Action> a = new ArrayList<>();
        if ("owner".equals(role())) {
            final boolean admin = "admin".equals(u.optString("role"));
            a.add(Action.menu(R.drawable.ic_manage_accounts, admin ? "取消管理员" : "设为管理员", () -> run(() -> {
                ChatApi.setRole(convId, uid, admin ? "member" : "admin");
                return true;
            }, r -> load())));
        }
        a.add(Action.menu(R.drawable.ic_remove, "移出群", () -> Dialogs.confirm(ctx(), "把 " + u.optString("name") + " 移出群？",
                null, "移出", true, () -> run(() -> {
                    ChatApi.removeMember(convId, uid);
                    return true;
                }, r -> load()))).danger());
        Dialogs.actions(ctx(), u.optString("name"), a);
    }

    private void rename() {
        Dialogs.prompt(ctx(), "改名称", null, conv.optString("name"), 1, "保存", t -> {
            if (t.trim().isEmpty()) return;
            run(() -> {
                ChatApi.rename(convId, t.trim());
                return true;
            }, r -> load());
        });
    }

    private void invite() {
        final Set<Long> inside = new HashSet<>();
        for (JSONObject u : Json.list(conv.optJSONArray("members"))) inside.add(u.optLong("id"));
        runBusy("正在读取通讯录…", () -> ChatApi.contacts(""), a -> {
            List<Option> opts = new ArrayList<>();
            for (Option o : ConvListScreen.contactOptions(a)) if (!inside.contains(((Number) o.value).longValue())) opts.add(o);
            if (opts.isEmpty()) {
                toast("通讯录里的老师都已经在群里了");
                return;
            }
            Dialogs.chooseMany(ctx(), "邀请成员", opts, null, ids -> {
                if (ids.isEmpty()) return;
                runBusy("正在邀请…", () -> {
                    ChatApi.invite(convId, ids);
                    return true;
                }, r -> load());
            });
        });
    }

    private void dissolve() {
        Dialogs.confirm(ctx(), "解散「" + conv.optString("name") + "」？",
                "解散后所有成员都看不到这个会话；管理员可以在回收站里恢复。", "解散", true,
                () -> runBusy("正在解散…", () -> {
                    ChatApi.dissolve(convId);
                    return true;
                }, r -> finish()));
    }
}
