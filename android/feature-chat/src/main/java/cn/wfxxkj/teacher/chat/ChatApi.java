package cn.wfxxkj.teacher.chat;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.Collection;

import cn.wfxxkj.teacher.core.net.ApiException;
import cn.wfxxkj.teacher.core.net.Http;
import cn.wfxxkj.teacher.core.net.Json;
import cn.wfxxkj.teacher.core.net.Params;

/** 实时通讯的接口（和网页版用的是同一套 /api/chat） */
final class ChatApi {
    private ChatApi() {}

    static JSONArray contacts(String q) throws ApiException {
        return Http.getArr("/chat/contacts", Params.of("q", q == null ? "" : q));
    }

    static JSONArray convs() throws ApiException {
        return Http.getArr("/chat/convs", null);
    }

    static JSONObject conv(long id) throws ApiException {
        return Http.getObj("/chat/convs/" + id, null);
    }

    static JSONObject createGroup(String kind, String name, Collection<?> memberIds) throws ApiException {
        return Http.asObj(Http.post("/chat/convs", Json.of("kind", kind, "name", name, "member_ids", Json.array(memberIds))));
    }

    static JSONObject direct(long userId) throws ApiException {
        return Http.asObj(Http.post("/chat/direct", Json.of("user_id", userId)));
    }

    static void rename(long id, String name) throws ApiException {
        Http.patch("/chat/convs/" + id, Json.of("name", name));
    }

    static void dissolve(long id) throws ApiException {
        Http.delete("/chat/convs/" + id, null);
    }

    static void invite(long id, Collection<?> userIds) throws ApiException {
        Http.post("/chat/convs/" + id + "/members", Json.of("user_ids", Json.array(userIds)));
    }

    static void removeMember(long id, long uid) throws ApiException {
        Http.delete("/chat/convs/" + id + "/members/" + uid, null);
    }

    static void setRole(long id, long uid, String role) throws ApiException {
        Http.patch("/chat/convs/" + id + "/members/" + uid, Json.of("role", role));
    }

    static void setMine(long id, String key, boolean on) throws ApiException {
        Http.patch("/chat/convs/" + id + "/me", Json.of(key, on));
    }

    static void read(long id, long lastId) throws ApiException {
        Http.post("/chat/convs/" + id + "/read", Json.of("last_id", lastId));
    }

    /** before：往前翻；都不给：最新的一页 */
    static JSONObject messages(long id, long before, long after) throws ApiException {
        Params p = Params.of("limit", 50);
        if (before > 0) p.add("before", before);
        if (after > 0) p.add("after", after);
        return Http.getObj("/chat/convs/" + id + "/messages", p);
    }

    static JSONObject send(long id, JSONObject body) throws ApiException {
        return Http.asObj(Http.post("/chat/convs/" + id + "/messages", body));
    }

    static void edit(long mid, String content) throws ApiException {
        Http.patch("/chat/messages/" + mid, Json.of("content", content));
    }

    static void recall(long mid) throws ApiException {
        Http.post("/chat/messages/" + mid + "/recall", null);
    }

    static void hide(long mid) throws ApiException {
        Http.post("/chat/messages/" + mid + "/hide", null);
    }

    static void forward(long mid, Collection<?> convIds) throws ApiException {
        Http.post("/chat/messages/" + mid + "/forward", Json.of("conv_ids", Json.array(convIds)));
    }

    /** 文件的下载 / 预览链接（带一小时有效的签名） */
    static JSONObject link(long mid) throws ApiException {
        return Http.getObj("/chat/messages/" + mid + "/link", null);
    }

    static JSONObject poll(long after) throws ApiException {
        return Http.getObj("/chat/poll", Params.of("after", after).add("wait", 25));
    }

    // ---------- 分片上传 ----------

    static JSONObject uploadInit(String name, long size, String sha256) throws ApiException {
        return Http.asObj(Http.post("/chat/upload/init", Json.of("name", name, "size", size, "sha256", sha256)));
    }

    static void uploadChunk(String uploadId, int index, byte[] data) throws ApiException {
        Http.putBytes("/chat/upload/" + uploadId + "/" + index, data);
    }

    static JSONObject uploadComplete(String uploadId) throws ApiException {
        return Http.asObj(Http.post("/chat/upload/" + uploadId + "/complete", null));
    }
}
