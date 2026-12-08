package cn.wfxxkj.teacher.chat;

import android.app.Dialog;
import android.content.Context;
import android.graphics.Color;
import android.net.Uri;
import android.text.InputType;
import android.text.SpannableString;
import android.text.Spanned;
import android.text.TextUtils;
import android.text.style.ForegroundColorSpan;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.widget.AbsListView;
import android.widget.BaseAdapter;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.ListView;
import android.widget.MediaController;
import android.widget.TextView;
import android.widget.VideoView;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

import cn.wfxxkj.teacher.core.R;
import cn.wfxxkj.teacher.core.io.Files;
import cn.wfxxkj.teacher.core.io.Images;
import cn.wfxxkj.teacher.core.io.Sys;
import cn.wfxxkj.teacher.core.nav.Action;
import cn.wfxxkj.teacher.core.nav.Screen;
import cn.wfxxkj.teacher.core.net.Http;
import cn.wfxxkj.teacher.core.net.Json;
import cn.wfxxkj.teacher.core.ui.Dialogs;
import cn.wfxxkj.teacher.core.ui.Option;
import cn.wfxxkj.teacher.core.ui.Palette;
import cn.wfxxkj.teacher.core.ui.Sheet;
import cn.wfxxkj.teacher.core.ui.Tone;
import cn.wfxxkj.teacher.core.ui.Ui;
import cn.wfxxkj.teacher.core.ui.V;
import cn.wfxxkj.teacher.core.util.Fmt;

/**
 * 一个会话的聊天页：消息列表（往上滑加载更早的）、输入框（表情、图片 / 文件、@）、
 * 长按消息回复 / 复制 / 转发 / 编辑 / 撤回 / 删除，自己发的消息下面显示已读情况。
 * 新消息由 {@link ChatCenter} 推过来；离开过再回来先补拉漏掉的。
 */
final class ChatScreen extends Screen implements ChatCenter.Listener {
    private static final int RECALL_SECONDS = 120;
    private static final Pattern AT = Pattern.compile("@[^\\s@]+");
    /** 文件链接一小时有效，缓存 50 分钟 */
    private static final Map<Long, Object[]> LINKS = new HashMap<>();

    private final long convId;
    private String name;
    private JSONObject conv;
    private final List<JSONObject> msgs = new ArrayList<>();
    private boolean hasMore, loadingOlder, loaded, visible;
    private long readSent;

    private ListView list;
    private final Adapter adapter = new Adapter();
    private LinearLayout composer;
    private TextView readonly;
    private EditText input;
    private LinearLayout replyBar;
    private TextView replyText;
    private TextView status;
    private JSONObject replyTo;
    private final Set<Long> mentions = new LinkedHashSet<>();
    private AtomicBoolean uploadCancel;

    ChatScreen(long convId, String name) {
        this.convId = convId;
        this.name = name;
    }

    @Override
    public String title() {
        return TextUtils.isEmpty(name) ? "聊天" : name;
    }

    @Override
    public String subtitle() {
        if (conv == null) return null;
        String kind = conv.optString("kind");
        int n = conv.optJSONArray("members") == null ? 0 : conv.optJSONArray("members").length();
        if ("group".equals(kind)) return "群聊 · " + n + " 人";
        if ("channel".equals(kind)) return "只读频道 · " + n + " 人";
        return null;
    }

    @Override
    public List<Action> actions() {
        if (conv == null) return Collections.emptyList();
        return Collections.singletonList(Action.icon(R.drawable.ic_more_vert,
                "direct".equals(conv.optString("kind")) ? "聊天设置" : "成员与设置",
                () -> push(new ChatInfoScreen(convId), r -> loadDetail())));
    }

    // ---------- 界面 ----------

    @Override
    protected View onCreateView(Context c) {
        Palette p = Palette.of(c);
        LinearLayout root = V.vbox(c);
        root.setBackgroundColor(p.page);

        list = new ListView(c);
        list.setDivider(null);
        list.setSelector(new android.graphics.drawable.ColorDrawable(Color.TRANSPARENT));
        list.setClipToPadding(false);
        list.setPadding(0, dp(8), 0, dp(8));
        list.setTranscriptMode(AbsListView.TRANSCRIPT_MODE_DISABLED);
        list.setAdapter(adapter);
        list.setOnScrollListener(new AbsListView.OnScrollListener() {
            @Override
            public void onScrollStateChanged(AbsListView v, int s) {}

            @Override
            public void onScroll(AbsListView v, int first, int count, int total) {
                if (loaded && first == 0 && hasMore && !loadingOlder && total > 0) loadOlder();
            }
        });
        root.addView(list, new LinearLayout.LayoutParams(V.MATCH, 0, 1f));

        status = V.text(c, "", V.CAPTION);
        V.pad(status, 16, 6, 16, 6);
        status.setBackgroundColor(p.surfaceAlt);
        status.setVisibility(View.GONE);
        status.setOnClickListener(v -> {
            if (uploadCancel != null) uploadCancel.set(true);
        });
        root.addView(status, V.matchWrap());

        replyBar = V.hbox(c);
        replyBar.setGravity(Gravity.CENTER_VERTICAL);
        replyBar.setBackgroundColor(p.surfaceAlt);
        V.pad(replyBar, 16, 4, 4, 4);
        replyText = V.lines(V.text(c, "", V.CAPTION), 2);
        replyBar.addView(replyText, V.fill());
        replyBar.addView(V.iconButton(c, R.drawable.ic_close, "取消回复", v -> setReply(null)));
        replyBar.setVisibility(View.GONE);
        root.addView(replyBar, V.matchWrap());

        readonly = V.notice(c, "这是只读频道，只有群主和管理员能发言", Tone.INFO);
        V.margins(readonly, 12, 8, 12, 12);
        readonly.setVisibility(View.GONE);
        root.addView(readonly);

        composer = V.hbox(c);
        composer.setGravity(Gravity.BOTTOM);
        composer.setBackgroundColor(p.surface);
        V.pad(composer, 4, 6, 8, 6);
        composer.addView(V.iconButton(c, R.drawable.ic_mood, "表情", v -> emoji()));
        composer.addView(V.iconButton(c, R.drawable.ic_attach_file, "图片或文件", v -> attach()));
        input = new EditText(c);
        input.setHint("输入消息");
        input.setTextSize(16);
        input.setMaxLines(5);
        input.setMinHeight(dp(40));
        input.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_MULTI_LINE
                | InputType.TYPE_TEXT_FLAG_CAP_SENTENCES);
        input.setBackground(V.round(c, p.surfaceAlt, 20));
        V.pad(input, 14, 8, 14, 8);
        LinearLayout.LayoutParams ilp = new LinearLayout.LayoutParams(0, V.WRAP, 1f);
        ilp.bottomMargin = dp(2);
        composer.addView(input, ilp);
        // 输入 @ 弹出成员（群聊、频道）
        input.addTextChangedListener(new android.text.TextWatcher() {
            @Override
            public void beforeTextChanged(CharSequence s, int st, int co, int af) {}

            @Override
            public void onTextChanged(CharSequence s, int st, int be, int co) {
                if (co == 1 && be == 0 && s.charAt(st) == '@' && conv != null
                        && !"direct".equals(conv.optString("kind"))) {
                    post(() -> pickMention(true), 50);
                }
            }

            @Override
            public void afterTextChanged(android.text.Editable s) {}
        });
        ImageView send = V.iconButton(c, R.drawable.ic_send, "发送", v -> sendText());
        send.setImageTintList(android.content.res.ColorStateList.valueOf(p.primary));
        composer.addView(send);
        composer.setVisibility(View.GONE);
        root.addView(composer, V.matchWrap());
        return root;
    }

    @Override
    protected void onFirstShow() {
        ChatCenter.addListener(this);
        load();
    }

    @Override
    protected void onShow() {
        visible = true;
        ChatCenter.viewing = convId;
        if (loaded) catchUp();
    }

    @Override
    protected void onHide() {
        visible = false;
        if (ChatCenter.viewing == convId) ChatCenter.viewing = 0;
    }

    @Override
    protected void onDestroy() {
        visible = false;
        ChatCenter.removeListener(this);
        if (ChatCenter.viewing == convId) ChatCenter.viewing = 0;
        if (uploadCancel != null) uploadCancel.set(true);
    }

    // ---------- 数据 ----------

    private void load() {
        run(() -> new Object[]{ChatApi.conv(convId), ChatApi.messages(convId, 0, 0)}, r -> {
            setDetail((JSONObject) ((Object[]) r)[0]);
            JSONObject page = (JSONObject) ((Object[]) r)[1];
            msgs.clear();
            msgs.addAll(Json.list(page.optJSONArray("items")));
            hasMore = page.optBoolean("has_more");
            loaded = true;
            adapter.notifyDataSetChanged();
            toBottom();
            markRead();
        }, e -> {
            toast(e.getMessage());
            finish();
            return true;
        });
    }

    private void loadDetail() {
        run(() -> ChatApi.conv(convId), this::setDetail, e -> {
            if (e instanceof cn.wfxxkj.teacher.core.net.ApiException
                    && ((cn.wfxxkj.teacher.core.net.ApiException) e).code == 404) {
                toast("你已不在这个会话里");
                finish();
                return true;
            }
            return false;
        });
    }

    private void setDetail(JSONObject d) {
        conv = d;
        name = d.optString("name");
        boolean canSend = d.optBoolean("can_send");
        composer.setVisibility(canSend ? View.VISIBLE : View.GONE);
        readonly.setVisibility(canSend ? View.GONE : View.VISIBLE);
        invalidateChrome();
        adapter.notifyDataSetChanged();
    }

    private void loadOlder() {
        if (msgs.isEmpty()) return;
        loadingOlder = true;
        final long first = msgs.get(0).optLong("id");
        run(() -> ChatApi.messages(convId, first, 0), page -> {
            loadingOlder = false;
            List<JSONObject> older = Json.list(page.optJSONArray("items"));
            hasMore = page.optBoolean("has_more");
            if (older.isEmpty()) return;
            msgs.addAll(0, older);
            adapter.notifyDataSetChanged();
            list.setSelection(older.size());
        }, e -> {
            loadingOlder = false;
            return false;
        });
    }

    /** 回到这个页面：补拉离开期间的新消息 */
    private void catchUp() {
        final long last = msgs.isEmpty() ? 0 : msgs.get(msgs.size() - 1).optLong("id");
        if (last == 0) {
            load();
            return;
        }
        run(() -> ChatApi.messages(convId, 0, last), page -> {
            boolean bottom = atBottom();
            for (JSONObject m : Json.list(page.optJSONArray("items"))) upsert(m);
            adapter.notifyDataSetChanged();
            if (bottom) toBottom();
            markRead();
        }, e -> true);
        loadDetail();
    }

    private void upsert(JSONObject m) {
        long id = m.optLong("id");
        for (int i = msgs.size() - 1; i >= 0; i--) {
            if (msgs.get(i).optLong("id") == id) {
                msgs.set(i, m);
                return;
            }
            if (msgs.get(i).optLong("id") < id) {
                msgs.add(i + 1, m);
                return;
            }
        }
        msgs.add(0, m);
    }

    private void markRead() {
        if (!visible || msgs.isEmpty()) return;
        final long last = msgs.get(msgs.size() - 1).optLong("id");
        if (last <= readSent) return;
        readSent = last;
        run(() -> {
            ChatApi.read(convId, last);
            return true;
        }, r -> {}, e -> true);
    }

    @Override
    public void onEvent(String type, JSONObject d) {
        if ("resync".equals(type)) {
            load();
            return;
        }
        if (d.optLong("conv_id") != convId) return;
        switch (type) {
            case "msg": {
                boolean bottom = atBottom();
                upsert(d);
                adapter.notifyDataSetChanged();
                JSONObject s = d.optJSONObject("sender");
                if (bottom || (s != null && s.optLong("id") == session().userId())) toBottom();
                markRead();
                break;
            }
            case "msg_upd":
                for (int i = 0; i < msgs.size(); i++) {
                    if (msgs.get(i).optLong("id") == d.optLong("id")) {
                        msgs.set(i, d);
                        adapter.notifyDataSetChanged();
                        break;
                    }
                }
                break;
            case "read":
                if (conv != null) {
                    for (JSONObject u : Json.list(conv.optJSONArray("members"))) {
                        if (u.optLong("id") == d.optLong("user_id")) Json.put(u, "last_read_id", d.optLong("last_read_id"));
                    }
                    adapter.notifyDataSetChanged();
                }
                break;
            case "me":
                if (d.has("hide")) {
                    long hid = d.optLong("hide");
                    for (int i = 0; i < msgs.size(); i++) {
                        if (msgs.get(i).optLong("id") == hid) {
                            msgs.remove(i);
                            adapter.notifyDataSetChanged();
                            break;
                        }
                    }
                }
                break;
            case "conv":
                if ("gone".equals(d.optString("what"))) {
                    toast(d.optBoolean("dissolved") ? "这个会话已解散" : "你已不在这个会话里");
                    finish();
                } else {
                    loadDetail();
                }
                break;
            default:
                break;
        }
    }

    private boolean atBottom() {
        int lastVisible = list.getLastVisiblePosition();
        return lastVisible < 0 || lastVisible >= adapter.getCount() - 2;
    }

    private void toBottom() {
        list.post(() -> list.setSelection(adapter.getCount() - 1));
    }

    // ---------- 发送 ----------

    private void sendText() {
        final String text = input.getText().toString();
        if (text.trim().isEmpty()) return;
        final List<Long> ats = new ArrayList<>();
        for (long uid : mentions) {
            JSONObject u = member(uid);
            if (u != null && text.contains("@" + u.optString("name"))) ats.add(uid);
        }
        final JSONObject body = Json.of("kind", "text", "content", text, "mentions", ats,
                "reply_to_id", replyTo == null ? null : replyTo.optLong("id"));
        input.setText("");
        mentions.clear();
        setReply(null);
        run(() -> ChatApi.send(convId, body), m -> {
            upsert(m);
            adapter.notifyDataSetChanged();
            toBottom();
        }, e -> {
            // 没发出去：把字放回输入框
            if (input.length() == 0) input.setText(text);
            return false;
        });
    }

    private void attach() {
        Dialogs.actions(ctx(), null, java.util.Arrays.asList(
                Action.menu(R.drawable.ic_image, "发送图片", () -> pickFiles(new String[]{"image/*"}, true, this::uploadAll)),
                Action.menu(R.drawable.ic_upload_file, "发送文件", () -> pickFiles(new String[]{"*/*"}, true, this::uploadAll))));
    }

    private void uploadAll(final List<Uri> files) {
        if (uploadCancel != null) {
            toast("上一个文件还在发送");
            return;
        }
        uploadNext(files, 0);
    }

    private void uploadNext(final List<Uri> files, final int i) {
        if (i >= files.size()) {
            uploadCancel = null;
            status.setVisibility(View.GONE);
            return;
        }
        final AtomicBoolean cancel = new AtomicBoolean();
        uploadCancel = cancel;
        final Uri uri = files.get(i);
        final String label = (files.size() > 1 ? "（" + (i + 1) + "/" + files.size() + "）" : "");
        status.setVisibility(View.VISIBLE);
        status.setText("正在准备发送" + label + "…");
        final Context appCtx = ctx().getApplicationContext();
        final Long reply = replyTo == null ? null : replyTo.optLong("id");
        run(() -> {
            Uploader.Result r = Uploader.upload(appCtx, uri, (stage, pct) -> main().post(() -> {
                if (!isDestroyed()) status.setText(stage + "中" + label + " " + pct + "%　点这里取消");
            }), cancel);
            String kind = MsgText.isImage(r.name) ? "image" : "file";
            return ChatApi.send(convId, Json.of("kind", kind, "blob_token", r.blobToken, "file_name", r.name,
                    "reply_to_id", reply));
        }, m -> {
            upsert(m);
            adapter.notifyDataSetChanged();
            toBottom();
            if (i == 0) setReply(null);
            uploadNext(files, i + 1);
        }, e -> {
            uploadCancel = null;
            status.setVisibility(View.GONE);
            if (cancel.get()) {
                toast("已取消发送（再发同一个文件会接着传）");
                return true;
            }
            return false;
        });
    }

    private void emoji() {
        final Sheet s = new Sheet(ctx(), "表情");
        Context c = ctx();
        LinearLayout grid = V.vbox(c);
        int perRow = Ui.wide(c) ? 12 : 8;
        LinearLayout row = null;
        for (int i = 0; i < MsgText.EMOJI.length; i++) {
            if (i % perRow == 0) {
                row = V.hbox(c);
                grid.addView(row, V.matchWrap());
            }
            final String e = MsgText.EMOJI[i];
            TextView t = V.text(c, e, V.H2);
            t.setGravity(Gravity.CENTER);
            t.setMinHeight(dp(44));
            V.clickable(t, 8, v -> {
                int at = Math.max(0, input.getSelectionStart());
                input.getText().insert(at, e);
                s.dismiss();
            });
            row.addView(t, new LinearLayout.LayoutParams(0, V.WRAP, 1f));
        }
        s.content(grid);
        s.show();
    }

    /** @ 某人：typed = 刚在输入框里打了 @（不用再插一个 @） */
    private void pickMention(final boolean typed) {
        if (conv == null) return;
        List<Option> opts = new ArrayList<>();
        for (JSONObject u : Json.list(conv.optJSONArray("members"))) {
            if (u.optLong("id") == session().userId()) continue;
            opts.add(new Option(u.optLong("id"), u.optString("name")));
        }
        Dialogs.choose(ctx(), "提醒谁看", opts, null, o -> {
            mentions.add(((Number) o.value).longValue());
            int at = Math.max(0, input.getSelectionStart());
            input.getText().insert(at, (typed ? "" : "@") + o.label + " ");
            Ui.showKeyboard(input);
        });
    }

    private void setReply(JSONObject m) {
        replyTo = m;
        if (m == null) {
            replyBar.setVisibility(View.GONE);
            return;
        }
        JSONObject s = m.optJSONObject("sender");
        replyText.setText("回复 " + (s == null ? "" : s.optString("name")) + "：" + MsgText.preview(m));
        replyBar.setVisibility(View.VISIBLE);
        Ui.showKeyboard(input);
    }

    // ---------- 消息操作 ----------

    private JSONObject member(long uid) {
        if (conv == null) return null;
        for (JSONObject u : Json.list(conv.optJSONArray("members"))) if (u.optLong("id") == uid) return u;
        return null;
    }

    private boolean mine(JSONObject m) {
        JSONObject s = m.optJSONObject("sender");
        return s != null && s.optLong("id") == session().userId();
    }

    private void msgActions(final JSONObject m) {
        if (m.optBoolean("recalled") || "system".equals(m.optString("kind"))) return;
        final long mid = m.optLong("id");
        final boolean mine = mine(m);
        boolean canSend = conv != null && conv.optBoolean("can_send");
        String role = conv == null ? "member" : conv.optString("role");
        boolean manager = "owner".equals(role) || "admin".equals(role);
        List<Action> a = new ArrayList<>();
        if (canSend) a.add(Action.menu(R.drawable.ic_reply, "回复", () -> setReply(m)));
        if ("text".equals(m.optString("kind"))) {
            a.add(Action.menu(R.drawable.ic_content_copy, "复制", () -> {
                Sys.copy(ctx(), "消息", m.optString("content"));
                toast("已复制");
            }));
        }
        a.add(Action.menu(R.drawable.ic_share, "转发", () -> forward(mid)));
        if (mine && "text".equals(m.optString("kind"))) {
            a.add(Action.menu(R.drawable.ic_edit, "编辑", () -> Dialogs.prompt(ctx(), "编辑消息", null,
                    m.optString("content"), 3, "保存", t -> {
                        if (t.trim().isEmpty()) return;
                        run(() -> {
                            ChatApi.edit(mid, t);
                            return true;
                        }, r -> {});
                    })));
        }
        if ((mine && withinRecall(m)) || (manager && !mine && conv != null && !"direct".equals(conv.optString("kind")))) {
            a.add(Action.menu(R.drawable.ic_undo, "撤回", () -> Dialogs.confirm(ctx(), "撤回这条消息？",
                    "撤回后大家都看不到这条消息的内容。", "撤回", true, () -> run(() -> {
                        ChatApi.recall(mid);
                        return true;
                    }, r -> {}))));
        }
        if (mine && conv != null && !"direct".equals(conv.optString("kind"))) {
            a.add(Action.menu(R.drawable.ic_done_all, "已读情况", () -> readers(m)));
        }
        a.add(Action.menu(R.drawable.ic_delete, "删除（只对自己隐藏）", () -> run(() -> {
            ChatApi.hide(mid);
            return true;
        }, r -> {
            for (int i = 0; i < msgs.size(); i++) {
                if (msgs.get(i).optLong("id") == mid) {
                    msgs.remove(i);
                    break;
                }
            }
            adapter.notifyDataSetChanged();
        })).danger());
        Dialogs.actions(ctx(), null, a);
    }

    private static boolean withinRecall(JSONObject m) {
        try {
            java.text.SimpleDateFormat f = new java.text.SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss", java.util.Locale.ROOT);
            long t = f.parse(m.optString("created_at")).getTime();
            return System.currentTimeMillis() - t < RECALL_SECONDS * 1000L;
        } catch (Exception e) {
            return false;
        }
    }

    private void forward(final long mid) {
        run(ChatApi::convs, a -> {
            List<Option> opts = new ArrayList<>();
            for (JSONObject c : Json.list(a)) {
                opts.add(new Option(c.optLong("id"), c.optString("name"),
                        "channel".equals(c.optString("kind")) ? "只读频道" : "group".equals(c.optString("kind")) ? "群聊" : "私聊"));
            }
            Dialogs.chooseMany(ctx(), "转发到", opts, null, ids -> {
                if (ids.isEmpty()) return;
                runBusy("正在转发…", () -> {
                    ChatApi.forward(mid, ids);
                    return true;
                }, r -> toast("已转发"));
            });
        });
    }

    private void readers(JSONObject m) {
        long mid = m.optLong("id");
        List<String> read = new ArrayList<>(), unread = new ArrayList<>();
        for (JSONObject u : Json.list(conv.optJSONArray("members"))) {
            if (u.optLong("id") == session().userId()) continue;
            (u.optLong("last_read_id") >= mid ? read : unread).add(u.optString("name"));
        }
        Dialogs.alert(ctx(), "已读情况", "已读（" + read.size() + "）：" + (read.isEmpty() ? "无" : TextUtils.join("、", read))
                + "\n\n未读（" + unread.size() + "）：" + (unread.isEmpty() ? "无" : TextUtils.join("、", unread)));
    }

    // ---------- 文件 ----------

    interface LinkOk {
        void done(JSONObject link);
    }

    private void withLink(final long mid, final LinkOk ok) {
        synchronized (LINKS) {
            Object[] hit = LINKS.get(mid);
            if (hit != null && System.currentTimeMillis() - (Long) hit[0] < 50 * 60_000L) {
                ok.done((JSONObject) hit[1]);
                return;
            }
        }
        run(() -> ChatApi.link(mid), l -> {
            synchronized (LINKS) {
                LINKS.put(mid, new Object[]{System.currentTimeMillis(), l});
            }
            ok.done(l);
        }, e -> true);
    }

    private void fileActions(final JSONObject m) {
        final JSONObject f = m.optJSONObject("file");
        if (f == null) return;
        if (f.optBoolean("expired")) {
            toast("文件已过保存期限或被管理员清理");
            return;
        }
        withLink(m.optLong("id"), l -> {
            List<Action> a = new ArrayList<>();
            final String ext = MsgText.ext(f.optString("name"));
            if (!TextUtils.isEmpty(l.optString("play"))) {
                // 音视频（5.4.1）：APP 里直接放，浏览器放不了的格式服务器转好码再放
                a.add(Action.menu(R.drawable.ic_play_arrow, "播放", () -> play(f.optString("name"), l)));
            } else if (!TextUtils.isEmpty(l.optString("office"))) {
                a.add(Action.menu(R.drawable.ic_visibility, "在线预览", () -> Sys.openUrl(ctx(), Http.absolute(l.optString("office")))));
            } else if ("pdf".equals(ext) || MsgText.isImage(f.optString("name"))) {
                a.add(Action.menu(R.drawable.ic_visibility, "在线预览", () -> Sys.openUrl(ctx(), Http.absolute(l.optString("inline")))));
            }
            a.add(Action.menu(R.drawable.ic_download, "下载到手机", () -> download(l)));
            Dialogs.actions(ctx(), f.optString("name") + "（" + Fmt.size(f.optLong("size")) + "）", a);
        });
    }

    private void download(final JSONObject l) {
        final String path = l.optString("download");
        Files.export(this, "正在下载…", () -> Http.download("GET", path.startsWith("/api") ? path.substring(4) : path,
                null, null), l.optString("name"));
    }

    private void play(final String name, final JSONObject l) {
        String st = l.optString("play_state");
        if ("working".equals(st)) {
            toast("服务器正在转换格式，稍后再播放");
            return;
        }
        if (!"ready".equals(st)) {
            toast("这个文件没法在线播放，请下载到手机后用播放器打开");
            return;
        }
        final boolean video = "video".equals(l.optString("play"));
        final Dialog d = new Dialog(ctx(), android.R.style.Theme_Black_NoTitleBar_Fullscreen);
        final FrameLayout box = new FrameLayout(ctx());
        box.setBackgroundColor(Color.BLACK);
        final VideoView vv = new VideoView(ctx());
        box.addView(vv, new FrameLayout.LayoutParams(video ? V.MATCH : 1, video ? V.WRAP : 1, Gravity.CENTER));
        if (!video) {
            TextView t = new TextView(ctx());
            t.setText("♪\n" + name);
            t.setTextColor(Color.WHITE);
            t.setTextSize(18);
            t.setGravity(Gravity.CENTER);
            V.pad(t, 24, 24, 24, 24);
            box.addView(t, new FrameLayout.LayoutParams(V.MATCH, V.WRAP, Gravity.CENTER));
        }
        final TextView close = new TextView(ctx());
        close.setText("关闭");
        close.setTextColor(Color.WHITE);
        close.setTextSize(16);
        V.pad(close, 20, 20, 20, 20);
        close.setOnClickListener(v -> d.dismiss());
        box.addView(close, new FrameLayout.LayoutParams(V.WRAP, V.WRAP, Gravity.TOP | Gravity.END));
        final MediaController mc = new MediaController(ctx());
        mc.setAnchorView(box);
        vv.setMediaController(mc);
        vv.setVideoURI(Uri.parse(Http.absolute(l.optString("play_url"))));
        vv.setOnPreparedListener(mp -> {
            vv.start();
            mc.show(0);
        });
        vv.setOnErrorListener((mp, what, extra) -> {
            toast("播放失败，可以下载到手机后用播放器打开");
            d.dismiss();
            return true;
        });
        box.setOnClickListener(v -> mc.show(0));
        d.setOnDismissListener(x -> vv.stopPlayback());
        d.setContentView(box);
        d.show();
    }

    private void previewImage(final JSONObject m) {
        withLink(m.optLong("id"), l -> {
            final Dialog d = new Dialog(ctx(), android.R.style.Theme_Black_NoTitleBar_Fullscreen);
            FrameLayout box = new FrameLayout(ctx());
            box.setBackgroundColor(Color.BLACK);
            ImageView iv = new ImageView(ctx());
            iv.setScaleType(ImageView.ScaleType.FIT_CENTER);
            box.addView(iv, new FrameLayout.LayoutParams(V.MATCH, V.MATCH));
            Images.load(iv, l.optString("inline"), ctx().getResources().getDisplayMetrics().widthPixels);
            iv.setOnClickListener(v -> d.dismiss());
            LinearLayout bar = V.hbox(ctx());
            bar.setGravity(Gravity.CENTER);
            V.pad(bar, 16, 16, 16, 32);
            bar.addView(V.button(ctx(), "保存到手机", V.BTN_TONAL, v -> {
                d.dismiss();
                download(l);
            }));
            V.addStart(bar, V.button(ctx(), "关闭", V.BTN_TONAL, v -> d.dismiss()), 12);
            box.addView(bar, new FrameLayout.LayoutParams(V.MATCH, V.WRAP, Gravity.BOTTOM));
            d.setContentView(box);
            d.show();
        });
    }

    // ---------- 列表 ----------

    private final class Adapter extends BaseAdapter {
        @Override
        public int getCount() {
            return msgs.size();
        }

        @Override
        public Object getItem(int i) {
            return msgs.get(i);
        }

        @Override
        public long getItemId(int i) {
            return msgs.get(i).optLong("id");
        }

        @Override
        public View getView(int i, View convert, ViewGroup parent) {
            LinearLayout row = convert instanceof LinearLayout ? (LinearLayout) convert : new LinearLayout(ctx());
            bindRow(row, msgs.get(i), i > 0 ? msgs.get(i - 1) : null);
            return row;
        }
    }

    private void bindRow(LinearLayout row, final JSONObject m, JSONObject prev) {
        Context c = ctx();
        Palette p = Palette.of(c);
        row.removeAllViews();
        row.setOrientation(LinearLayout.VERTICAL);
        row.setOnLongClickListener(null);
        V.pad(row, 12, 6, 12, 6);
        // 跨天了插一条日期
        String day = m.optString("created_at").length() >= 10 ? m.optString("created_at").substring(0, 10) : "";
        String prevDay = prev == null ? "" : prev.optString("created_at");
        if (prevDay.length() >= 10) prevDay = prevDay.substring(0, 10);
        if (!day.equals(prevDay) && !day.isEmpty()) {
            TextView dt = V.text(c, day, V.CAPTION);
            dt.setGravity(Gravity.CENTER);
            V.pad(dt, 0, 6, 0, 6);
            row.addView(dt, V.matchWrap());
        }
        JSONObject sender = m.optJSONObject("sender");
        String senderName = sender == null ? "" : sender.optString("name");
        if ("system".equals(m.optString("kind")) || m.optBoolean("recalled")) {
            String text = m.optBoolean("recalled") ? (mine(m) ? "你" : senderName) + " 撤回了一条消息" : m.optString("content");
            TextView t = V.text(c, text, V.CAPTION);
            t.setGravity(Gravity.CENTER);
            V.pad(t, 24, 2, 24, 2);
            row.addView(t, V.matchWrap());
            return;
        }
        final boolean mine = mine(m);
        LinearLayout line = V.hbox(c);
        line.setGravity(mine ? Gravity.END | Gravity.TOP : Gravity.START | Gravity.TOP);
        Avatar av = new Avatar(c, 36);
        av.bind(senderName, sender == null ? "" : sender.optString("avatar"), "user");
        LinearLayout col = V.vbox(c);
        col.setGravity(mine ? Gravity.END : Gravity.START);
        TextView who = V.text(c, (mine ? "" : senderName + "  ") + MsgText.time(m.optString("created_at"), false), V.CAPTION);
        col.addView(who);

        LinearLayout bubble = V.vbox(c);
        bubble.setBackground(V.round(c, mine ? p.primarySoft : p.surface, 12));
        V.pad(bubble, 12, 8, 12, 8);
        int maxW = (int) (c.getResources().getDisplayMetrics().widthPixels * (Ui.wide(c) ? 0.5f : 0.68f));
        if (m.optInt("forward_from") > 0) bubble.addView(V.tag(c, "转发", Tone.NEUTRAL));
        JSONObject reply = m.optJSONObject("reply");
        if (reply != null) {
            TextView q = V.lines(V.text(c, (TextUtils.isEmpty(reply.optString("sender_name")) ? ""
                    : reply.optString("sender_name") + "：") + reply.optString("text"), V.CAPTION), 2);
            q.setMaxWidth(maxW);
            q.setBackground(V.round(c, p.surfaceAlt, 6));
            V.pad(q, 8, 4, 8, 4);
            V.addTop(bubble, q, 2);
        }
        String kind = m.optString("kind");
        final JSONObject f = m.optJSONObject("file");
        if ("image".equals(kind) && f != null && !f.optBoolean("expired")) {
            final ImageView iv = new ImageView(c);
            iv.setAdjustViewBounds(true);
            iv.setMaxWidth(Math.min(maxW, dp(220)));
            iv.setMaxHeight(dp(260));
            iv.setMinimumWidth(dp(80));
            iv.setMinimumHeight(dp(60));
            iv.setScaleType(ImageView.ScaleType.FIT_START);
            withLink(m.optLong("id"), l -> Images.load(iv, l.optString("thumb"), dp(220)));
            iv.setOnClickListener(v -> previewImage(m));
            V.addTop(bubble, iv, reply != null ? 6 : 0);
            bubble.setPadding(dp(4), dp(4), dp(4), dp(4));
        } else if (f != null) {
            LinearLayout fr = V.hbox(c);
            fr.setGravity(Gravity.CENTER_VERTICAL);
            fr.addView(V.iconTile(c, R.drawable.ic_description, f.optBoolean("expired") ? Tone.NEUTRAL : Tone.PRIMARY));
            LinearLayout ft = V.vbox(c);
            TextView fn = V.lines(V.text(c, f.optString("name"), V.BODY2), 2);
            fn.setMaxWidth(maxW - dp(64));
            ft.addView(fn);
            ft.addView(V.text(c, f.optBoolean("expired") ? "已过期" : Fmt.size(f.optLong("size")), V.CAPTION));
            V.addStart(fr, ft, 10);
            fr.setOnClickListener(v -> fileActions(m));
            V.addTop(bubble, fr, reply != null ? 6 : 0);
        } else {
            TextView t = V.text(c, highlight(m.optString("content"), p.primary), V.BODY);
            t.setMaxWidth(maxW);
            V.addTop(bubble, t, reply != null ? 6 : 0);
        }
        bubble.setOnLongClickListener(v -> {
            msgActions(m);
            return true;
        });
        LinearLayout.LayoutParams blp = new LinearLayout.LayoutParams(V.WRAP, V.WRAP);
        blp.topMargin = dp(3);
        col.addView(bubble, blp);
        String meta = m.optBoolean("edited") ? "已编辑" : "";
        if (mine) {
            String rs = readState(m);
            if (!rs.isEmpty()) meta = meta.isEmpty() ? rs : meta + " · " + rs;
        }
        if (!meta.isEmpty()) {
            col.addView(V.text(c, meta, V.CAPTION));
        }
        if (mine) {
            line.addView(col);
            V.addStart(line, av, 8);
        } else {
            line.addView(av);
            V.addStart(line, col, 8);
        }
        row.addView(line, V.matchWrap());
    }

    private String readState(JSONObject m) {
        if (conv == null) return "";
        long mid = m.optLong("id");
        int others = 0, read = 0;
        for (JSONObject u : Json.list(conv.optJSONArray("members"))) {
            if (u.optLong("id") == session().userId()) continue;
            others++;
            if (u.optLong("last_read_id") >= mid) read++;
        }
        if (others == 0) return "";
        if ("direct".equals(conv.optString("kind"))) return read > 0 ? "已读" : "未读";
        return read >= others ? "全部已读" : read + " 人已读";
    }

    private static CharSequence highlight(String s, int color) {
        SpannableString sp = new SpannableString(s);
        Matcher mt = AT.matcher(s);
        while (mt.find()) sp.setSpan(new ForegroundColorSpan(color), mt.start(), mt.end(), Spanned.SPAN_EXCLUSIVE_EXCLUSIVE);
        return sp;
    }
}
