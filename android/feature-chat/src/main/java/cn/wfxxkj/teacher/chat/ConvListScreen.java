package cn.wfxxkj.teacher.chat;

import android.content.Context;
import android.text.TextUtils;
import android.view.Gravity;
import android.view.View;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.TextView;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;

import cn.wfxxkj.teacher.core.R;
import cn.wfxxkj.teacher.core.nav.Action;
import cn.wfxxkj.teacher.core.nav.Screen;
import cn.wfxxkj.teacher.core.net.Json;
import cn.wfxxkj.teacher.core.ui.Dialogs;
import cn.wfxxkj.teacher.core.ui.ItemList;
import cn.wfxxkj.teacher.core.ui.Option;
import cn.wfxxkj.teacher.core.ui.Palette;
import cn.wfxxkj.teacher.core.ui.SearchBox;
import cn.wfxxkj.teacher.core.ui.Tone;
import cn.wfxxkj.teacher.core.ui.V;

/** 「通讯」标签首页：会话列表（置顶的在前，带未读数），右下角发起私聊、建群聊、建只读频道 */
final class ConvListScreen extends Screen implements ChatCenter.Listener {

    private ItemList<JSONObject> list;
    private SearchBox search;
    private final List<JSONObject> all = new ArrayList<>();
    private boolean reloadQueued;

    @Override
    public String title() {
        return "实时通讯";
    }

    @Override
    protected View onCreateView(Context ctx) {
        list = new ItemList<>(ctx, new ItemList.Binder<JSONObject>() {
            @Override
            public View create(Context c) {
                return new ConvRow(c);
            }

            @Override
            public void bind(View v, JSONObject item, int position) {
                ((ConvRow) v).bind(item);
            }
        });
        list.setFlat(true);
        search = new SearchBox(ctx, "查找会话");
        search.setOnSearch(k -> filter());
        list.addHeader(search.padded());
        list.setOnRefresh(this::load);
        list.setOnItemClick((c, pos) -> open(c.optLong("id"), c.optString("name")));
        list.setOnItemLongClick((c, pos) -> more(c));
        list.setEmpty("还没有会话", "点右下角找同事私聊，或者建一个群聊", "发起私聊", this::newDirect);
        ChatCenter.addListener(this);
        return list;
    }

    @Override
    protected void onFirstShow() {
        list.loading();
    }

    @Override
    protected void onShow() {
        load();
        long pending = ChatCenter.takePendingOpen();
        if (pending > 0) open(pending, "");
    }

    @Override
    protected void onDestroy() {
        ChatCenter.removeListener(this);
    }

    @Override
    public Action fab() {
        return Action.icon(R.drawable.ic_add, "新建", () -> Dialogs.actions(ctx(), null, Arrays.asList(
                Action.menu(R.drawable.ic_person, "发起私聊", this::newDirect),
                Action.menu(R.drawable.ic_groups, "新建群聊", () -> newGroup("group")),
                Action.menu(R.drawable.ic_campaign, "新建只读频道", () -> newGroup("channel")))));
    }

    @Override
    public void onEvent(String type, JSONObject data) {
        if ("open".equals(type)) {
            long id = ChatCenter.takePendingOpen();
            if (id > 0) open(id, "");
            return;
        }
        if ("msg_upd".equals(type)) return;
        // 一阵消息进来只重拉一次
        if (reloadQueued) return;
        reloadQueued = true;
        post(() -> {
            reloadQueued = false;
            load();
        }, 400);
    }

    private void load() {
        run(ChatApi::convs, a -> {
            all.clear();
            all.addAll(Json.list(a));
            filter();
        }, e -> {
            if (all.isEmpty()) list.error(e.getMessage(), this::load);
            return all.isEmpty();
        });
    }

    private void filter() {
        String k = search.keyword().trim();
        if (k.isEmpty()) {
            list.setItems(all);
            return;
        }
        List<JSONObject> out = new ArrayList<>();
        for (JSONObject c : all) if (c.optString("name").contains(k)) out.add(c);
        list.setItems(out);
    }

    private void open(long id, String name) {
        push(new ChatScreen(id, name));
    }

    private void more(final JSONObject c) {
        final long id = c.optLong("id");
        final boolean pinned = c.optBoolean("pinned");
        final boolean muted = c.optBoolean("muted");
        Dialogs.actions(ctx(), c.optString("name"), Arrays.asList(
                Action.menu(R.drawable.ic_push_pin, pinned ? "取消置顶" : "置顶会话",
                        () -> run(() -> {
                            ChatApi.setMine(id, "pinned", !pinned);
                            return true;
                        }, r -> load())),
                Action.menu(R.drawable.ic_notifications_off, muted ? "取消免打扰" : "消息免打扰",
                        () -> run(() -> {
                            ChatApi.setMine(id, "muted", !muted);
                            return true;
                        }, r -> load()))));
    }

    // ---------- 新建 ----------

    private void newDirect() {
        runBusy("正在读取通讯录…", () -> ChatApi.contacts(""), a -> {
            List<Option> opts = contactOptions(a);
            if (opts.isEmpty()) {
                toast("通讯录里还没有别的老师");
                return;
            }
            Dialogs.choose(ctx(), "发起私聊", opts, null, o -> runBusy("正在打开…",
                    () -> ChatApi.direct(((Number) o.value).longValue()),
                    conv -> open(conv.optLong("id"), o.label)));
        });
    }

    private void newGroup(final String kind) {
        final String what = "channel".equals(kind) ? "只读频道" : "群聊";
        Dialogs.prompt(ctx(), "新建" + what, "channel".equals(kind) ? "频道名称，比如：教研组通知" : "群聊名称，比如：七年级备课组",
                null, 1, "下一步：选成员", name -> {
                    final String n = name.trim();
                    if (n.isEmpty()) {
                        toast("请填写名称");
                        return;
                    }
                    runBusy("正在读取通讯录…", () -> ChatApi.contacts(""), a ->
                            Dialogs.chooseMany(ctx(), "选择成员", contactOptions(a), null, ids ->
                                    runBusy("正在创建…", () -> ChatApi.createGroup(kind, n, ids),
                                            conv -> open(conv.optLong("id"), n))));
                });
    }

    /** 通讯录 → 选项（姓名 + 简介 / 任教班级） */
    static List<Option> contactOptions(JSONArray a) {
        List<Option> opts = new ArrayList<>();
        for (JSONObject u : Json.list(a)) {
            String sub = !TextUtils.isEmpty(u.optString("bio")) ? u.optString("bio") : u.optString("grade_class");
            opts.add(new Option(u.optLong("id"), u.optString("name"), TextUtils.isEmpty(sub) ? null : sub));
        }
        return opts;
    }

    // ---------- 一行会话 ----------

    private static final class ConvRow extends LinearLayout {
        private final Avatar avatar;
        private final TextView name, tag, time, preview, badge;
        private final ImageView muteIcon;

        ConvRow(Context c) {
            super(c);
            Palette p = Palette.of(c);
            setOrientation(HORIZONTAL);
            setGravity(Gravity.CENTER_VERTICAL);
            V.pad(this, 16, 12, 16, 12);
            avatar = new Avatar(c, 46);
            addView(avatar);
            LinearLayout texts = V.vbox(c);
            LinearLayout top = V.hbox(c);
            top.setGravity(Gravity.CENTER_VERTICAL);
            name = V.oneLine(V.bold(V.text(c, "", V.BODY)));
            top.addView(name, new LayoutParams(0, V.WRAP, 1f));
            tag = V.tag(c, "", Tone.INFO);
            top.addView(tag);
            time = V.text(c, "", V.CAPTION);
            V.addStart(top, time, 8);
            texts.addView(top, V.matchWrap());
            LinearLayout bottom = V.hbox(c);
            bottom.setGravity(Gravity.CENTER_VERTICAL);
            preview = V.oneLine(V.text(c, "", V.BODY2));
            preview.setTextColor(p.text2);
            bottom.addView(preview, new LayoutParams(0, V.WRAP, 1f));
            muteIcon = V.icon(c, R.drawable.ic_notifications_off, p.text3, 16);
            V.addStart(bottom, muteIcon, 6);
            badge = V.badge(c, 0);
            V.addStart(bottom, badge, 6);
            V.addTop(texts, bottom, 4);
            LayoutParams lp = new LayoutParams(0, V.WRAP, 1f);
            lp.leftMargin = cn.wfxxkj.teacher.core.ui.Ui.dp(c, 12);
            addView(texts, lp);
        }

        void bind(JSONObject c) {
            Palette p = Palette.of(getContext());
            String kind = c.optString("kind");
            JSONObject peer = c.optJSONObject("peer");
            avatar.bind(c.optString("name"), peer == null ? "" : peer.optString("avatar"), kind);
            name.setText(c.optString("name"));
            boolean group = "group".equals(kind), channel = "channel".equals(kind);
            tag.setVisibility(channel || group ? VISIBLE : GONE);
            tag.setText(channel ? "频道" : "群 " + c.optInt("members"));
            JSONObject last = c.optJSONObject("last");
            String text = "";
            if (last != null) {
                text = last.optString("text");
                String who = last.optString("sender_name");
                if (!"direct".equals(kind) && !TextUtils.isEmpty(who) && !"system".equals(last.optString("kind")))
                    text = who + "：" + text;
            }
            boolean atMe = c.optBoolean("at_me") && c.optInt("unread") > 0;
            if (atMe) {
                android.text.SpannableStringBuilder sb = new android.text.SpannableStringBuilder("[有人@我] ");
                sb.setSpan(new android.text.style.ForegroundColorSpan(p.danger), 0, sb.length(), 0);
                sb.append(text);
                preview.setText(sb);
            } else {
                preview.setText(text);
            }
            time.setText(MsgText.time(c.optString("last_at", null), false));
            boolean muted = c.optBoolean("muted");
            muteIcon.setVisibility(muted ? VISIBLE : GONE);
            int unread = c.optInt("unread");
            badge.setVisibility(unread > 0 ? VISIBLE : GONE);
            badge.setText(unread > 99 ? "99+" : String.valueOf(unread));
            badge.setBackground(V.round(getContext(), muted ? p.text3 : p.danger, 9));
            setBackgroundColor(c.optBoolean("pinned") ? p.surfaceAlt : p.surface);
        }
    }
}
