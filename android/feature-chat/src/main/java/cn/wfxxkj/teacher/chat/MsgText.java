package cn.wfxxkj.teacher.chat;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.Locale;

/** 消息的一句话摘要、@ 判断、文件类型（和网页版一致） */
final class MsgText {
    private MsgText() {}

    static final String[] IMAGE_EXTS = {"jpg", "jpeg", "png", "gif", "bmp", "webp"};

    static String preview(JSONObject m) {
        if (m.optBoolean("recalled")) return "撤回了一条消息";
        String kind = m.optString("kind");
        JSONObject f = m.optJSONObject("file");
        if ("image".equals(kind)) return "[图片]";
        if ("file".equals(kind)) return "[文件] " + (f == null ? "" : f.optString("name"));
        return m.optString("content");
    }

    static boolean mentions(JSONObject m, long uid) {
        JSONArray a = m.optJSONArray("mentions");
        if (a == null) return false;
        for (int i = 0; i < a.length(); i++) if (a.optLong(i) == uid) return true;
        return false;
    }

    static String ext(String name) {
        int dot = name == null ? -1 : name.lastIndexOf('.');
        return dot < 0 ? "" : name.substring(dot + 1).toLowerCase(Locale.ROOT);
    }

    static boolean isImage(String name) {
        String e = ext(name);
        for (String x : IMAGE_EXTS) if (x.equals(e)) return true;
        return false;
    }

    /** "2026-12-08T09:14:00" → 今天的显示 "09:14"，别的天 "12-08 09:14" */
    static String time(String iso, boolean full) {
        if (iso == null || iso.length() < 16) return "";
        String today = new java.text.SimpleDateFormat("yyyy-MM-dd", Locale.ROOT).format(new java.util.Date());
        String d = iso.substring(0, 10);
        String hm = iso.substring(11, 16);
        if (d.equals(today)) return hm;
        return full ? iso.substring(5, 10) + " " + hm : iso.substring(5, 10);
    }

    static final String[] EMOJI = {
            "😀", "😁", "😂", "🤣", "😊", "😍", "😘", "😎", "🤔", "😐", "😅", "😭", "😡", "😱", "😴", "🙄",
            "😉", "🙂", "🙃", "😇", "🥳", "🤗", "🤝", "👍", "👎", "👏", "🙏", "💪", "👌", "✌️", "👋", "🙌",
            "❤️", "💔", "🔥", "⭐", "🌟", "🎉", "🎊", "🎁", "🌹", "☕", "🍵", "🍉", "📚", "✏️", "📝", "📌",
            "✅", "❌", "❓", "❗", "⚠️", "💯", "🆗", "⏰", "📅", "📢", "💡", "🔔", "📎", "🏫", "🧑‍🏫", "🎓"
    };
}
