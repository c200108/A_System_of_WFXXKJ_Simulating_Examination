package cn.wfxxkj.teacher.chat;

import android.app.Activity;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.os.Build;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.HashMap;
import java.util.Map;
import java.util.concurrent.CopyOnWriteArrayList;

import cn.wfxxkj.teacher.core.R;
import cn.wfxxkj.teacher.core.nav.Screen;
import cn.wfxxkj.teacher.core.net.Json;
import cn.wfxxkj.teacher.core.session.Session;

/**
 * 实时通讯的后台收消息：APP 在前台时长轮询 /api/chat/poll，把新事件分给打开着的聊天页面，
 * 算底部「通讯」标签上的未读数，有新消息（不是自己发的、没设免打扰、不是正看着的会话）时弹系统通知。
 * APP 退到后台就停（和 SessionKeeper 一样，后台不发请求）。
 */
public final class ChatCenter {

    /** 收到一条事件（主线程）。type：msg / msg_upd / read / conv / me / resync */
    public interface Listener {
        void onEvent(String type, JSONObject data);
    }

    /** 未读总数变了（主线程） */
    public interface UnreadListener {
        void onUnread(int total);
    }

    /** 点通知打开 MainActivity 时带的会话 id */
    public static final String EXTRA_CONV = "wfxx.chat.conv";

    private static final String CHANNEL = "chat";
    private static final CopyOnWriteArrayList<Listener> LISTENERS = new CopyOnWriteArrayList<>();
    private static final Map<Long, Boolean> MUTED = new HashMap<>();
    private static UnreadListener unreadListener;
    private static Context app;
    private static Class<? extends Activity> activityClass;
    private static volatile int generation;
    private static int unread;
    /** 正在看的会话（这个会话来消息不弹通知） */
    static volatile long viewing;
    /** 点通知要打开、还没打开的会话 */
    private static long pendingOpen;

    private ChatCenter() {}

    public static void addListener(Listener l) {
        LISTENERS.addIfAbsent(l);
    }

    public static void removeListener(Listener l) {
        LISTENERS.remove(l);
    }

    public static int unread() {
        return unread;
    }

    /** MainActivity.onStart 调 */
    public static void start(Activity a, UnreadListener onUnread) {
        app = a.getApplicationContext();
        activityClass = a.getClass();
        unreadListener = onUnread;
        askNotificationPermission(a);
        final int gen = ++generation;
        Screen.io().execute(() -> loop(gen));
    }

    /** MainActivity.onStop 调 */
    public static void stop() {
        generation++;
    }

    /** 点通知回到 APP：记下要打开的会话，「通讯」首页拿走 */
    public static boolean handleIntent(Intent i) {
        long id = i == null ? 0 : i.getLongExtra(EXTRA_CONV, 0);
        if (id <= 0) return false;
        i.removeExtra(EXTRA_CONV);
        pendingOpen = id;
        if (app != null) {
            NotificationManager nm = (NotificationManager) app.getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null) nm.cancel((int) id);
        }
        dispatch("open", Json.of("conv_id", id));
        return true;
    }

    static long takePendingOpen() {
        long id = pendingOpen;
        pendingOpen = 0;
        return id;
    }

    // ---------- 收事件 ----------

    private static void loop(int gen) {
        long after = 0;
        int fails = 0;
        refreshUnread();
        while (gen == generation && Session.get().loggedIn()) {
            try {
                JSONObject r = ChatApi.poll(after);
                fails = 0;
                long last = r.optLong("last");
                if (r.optBoolean("resync")) {
                    after = last;
                    refreshUnread();
                    dispatch("resync", new JSONObject());
                    continue;
                }
                if (after == 0) {
                    // 第一次：只拿到当前的事件号，之后从这里往后收
                    after = last;
                    continue;
                }
                JSONArray evs = r.optJSONArray("events");
                boolean changed = false;
                if (evs != null) {
                    for (int i = 0; i < evs.length(); i++) {
                        JSONObject ev = evs.optJSONObject(i);
                        if (ev == null) continue;
                        after = Math.max(after, ev.optLong("id"));
                        String type = ev.optString("type");
                        JSONObject data = ev.optJSONObject("data");
                        if (data == null) data = new JSONObject();
                        if ("msg".equals(type)) notifyMessage(data);
                        if (!"msg_upd".equals(type)) changed = true;
                        dispatch(type, data);
                    }
                }
                // 两个进程各自答，last 可能比自己收到的还小：取大的，免得重复收
                after = Math.max(after, last);
                if (changed && gen == generation) refreshUnread();
            } catch (Exception e) {
                // 服务器还没升级到带实时通讯的版本：不再问
                if (e instanceof cn.wfxxkj.teacher.core.net.ApiException
                        && ((cn.wfxxkj.teacher.core.net.ApiException) e).code == 404) return;
                fails++;
                try {
                    Thread.sleep(Math.min(30_000, 2_000L * fails));
                } catch (InterruptedException ignored) {
                    return;
                }
            }
        }
    }

    private static void dispatch(final String type, final JSONObject data) {
        Screen.main().post(() -> {
            for (Listener l : LISTENERS) {
                try {
                    l.onEvent(type, data);
                } catch (Exception ignored) {
                    // 一个页面出错不影响别的页面
                }
            }
        });
    }

    static void refreshUnreadAsync() {
        Screen.io().execute(ChatCenter::refreshUnread);
    }

    /** 重新数一遍未读（会话列表接口里带着每个会话的未读数，免打扰的不算） */
    static void refreshUnread() {
        try {
            JSONArray a = ChatApi.convs();
            int n = 0;
            synchronized (MUTED) {
                MUTED.clear();
                for (int i = 0; i < a.length(); i++) {
                    JSONObject c = a.optJSONObject(i);
                    if (c == null) continue;
                    boolean muted = c.optBoolean("muted");
                    MUTED.put(c.optLong("id"), muted);
                    if (!muted) n += c.optInt("unread");
                }
            }
            final int total = n;
            Screen.main().post(() -> {
                unread = total;
                if (unreadListener != null) unreadListener.onUnread(total);
            });
        } catch (Exception ignored) {
            // 连不上：下一次再数
        }
    }

    // ---------- 系统通知 ----------

    private static void askNotificationPermission(Activity a) {
        if (Build.VERSION.SDK_INT < 33) return;
        String perm = "android.permission.POST_NOTIFICATIONS";
        if (a.checkSelfPermission(perm) == PackageManager.PERMISSION_GRANTED) return;
        // 只问一次：老师拒绝了就不再烦他
        if ("1".equals(Session.get().prefs().ui("chat_notify_asked", ""))) return;
        Session.get().prefs().setUi("chat_notify_asked", "1");
        a.requestPermissions(new String[]{perm}, 7301);
    }

    private static void notifyMessage(JSONObject m) {
        long conv = m.optLong("conv_id");
        JSONObject sender = m.optJSONObject("sender");
        long me = Session.get().userId();
        if (sender == null || sender.optLong("id") == me) return;
        if ("system".equals(m.optString("kind"))) return;
        Boolean muted;
        synchronized (MUTED) {
            muted = MUTED.get(conv);
        }
        boolean atMe = MsgText.mentions(m, me);
        if (Boolean.TRUE.equals(muted) && !atMe) return;
        if (conv == viewing) return;
        Context c = app;
        if (c == null || activityClass == null) return;
        NotificationManager nm = (NotificationManager) c.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) return;
        if (nm.getNotificationChannel(CHANNEL) == null) {
            NotificationChannel ch = new NotificationChannel(CHANNEL, "实时通讯新消息", NotificationManager.IMPORTANCE_HIGH);
            ch.setDescription("APP 打开时收到的同事消息");
            nm.createNotificationChannel(ch);
        }
        Intent open = new Intent(c, activityClass).putExtra(EXTRA_CONV, conv)
                .addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        PendingIntent pi = PendingIntent.getActivity(c, (int) conv, open,
                PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        String title = sender.optString("name");
        String text = (atMe ? "[有人@我] " : "") + MsgText.preview(m);
        Notification n = new Notification.Builder(c, CHANNEL)
                .setSmallIcon(R.drawable.ic_chat)
                .setContentTitle(title)
                .setContentText(text)
                .setStyle(new Notification.BigTextStyle().bigText(text))
                .setAutoCancel(true)
                .setContentIntent(pi)
                .setCategory(Notification.CATEGORY_MESSAGE)
                .build();
        try {
            nm.notify((int) conv, n);
        } catch (SecurityException ignored) {
            // 没给通知权限
        }
    }
}
