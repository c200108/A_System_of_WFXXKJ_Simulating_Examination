package cn.wfxxkj.teacher.chat;

import android.content.ContentResolver;
import android.content.Context;
import android.database.Cursor;
import android.net.Uri;
import android.provider.OpenableColumns;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.IOException;
import java.io.InputStream;
import java.security.MessageDigest;
import java.util.HashSet;
import java.util.Set;
import java.util.concurrent.atomic.AtomicBoolean;

import cn.wfxxkj.teacher.core.net.Http;

/**
 * 聊天文件上传：先算 SHA-256 问服务器有没有（有就秒传），没有就按服务器给的分片大小一片一片 PUT，
 * 已经传过的分片跳过（断点续传：断网、退出后再发同一个文件接着传），最后合并校验，拿到 blob_token 发消息。
 */
final class Uploader {

    interface Progress {
        /** 后台线程调：stage 是「校验」或「上传」，percent 0~100 */
        void on(String stage, int percent);
    }

    static final class Result {
        String blobToken;
        String name;
        long size;
    }

    private Uploader() {}

    static Result upload(Context c, Uri uri, Progress p, AtomicBoolean cancel) throws Exception {
        ContentResolver cr = c.getContentResolver();
        String name = Http.displayName(cr, uri);
        if (name == null || name.isEmpty()) name = "文件";
        long size = sizeOf(cr, uri);
        long[] counted = new long[1];
        String sha = sha256(cr, uri, size, p, cancel, counted);
        if (size < 0) size = counted[0];
        if (size <= 0) throw new IOException("不能发送空文件");

        JSONObject init = ChatApi.uploadInit(name, size, sha);
        Result r = new Result();
        r.name = init.optString("name", name);
        r.size = size;
        if (init.optBoolean("instant")) {
            r.blobToken = init.optString("blob_token");
            p.on("上传", 100);
            return r;
        }
        String id = init.getString("upload_id");
        int chunk = init.getInt("chunk_size");
        int count = init.getInt("chunks");
        Set<Integer> got = new HashSet<>();
        JSONArray rec = init.optJSONArray("received");
        if (rec != null) for (int i = 0; i < rec.length(); i++) got.add(rec.optInt(i));
        byte[] buf = new byte[chunk];
        InputStream in = cr.openInputStream(uri);
        if (in == null) throw new IOException("读不了这个文件");
        try {
            for (int i = 0; i < count; i++) {
                if (cancel.get()) throw new IOException("已取消");
                int len = (int) Math.min(chunk, size - (long) i * chunk);
                if (got.contains(i)) {
                    skipFully(in, len);
                } else {
                    readFully(in, buf, len);
                    byte[] part = len == buf.length ? buf : java.util.Arrays.copyOf(buf, len);
                    sendWithRetry(id, i, part, cancel);
                }
                p.on("上传", (int) ((i + 1) * 100L / count));
            }
        } finally {
            in.close();
        }
        r.blobToken = ChatApi.uploadComplete(id).optString("blob_token");
        return r;
    }

    private static void sendWithRetry(String id, int index, byte[] data, AtomicBoolean cancel) throws Exception {
        for (int attempt = 1; ; attempt++) {
            try {
                ChatApi.uploadChunk(id, index, data);
                return;
            } catch (Exception e) {
                if (attempt >= 3 || cancel.get()) throw e;
                Thread.sleep(1000L * attempt);
            }
        }
    }

    static long sizeOf(ContentResolver cr, Uri uri) {
        Cursor cur = null;
        try {
            cur = cr.query(uri, new String[]{OpenableColumns.SIZE}, null, null, null);
            if (cur != null && cur.moveToFirst() && !cur.isNull(0)) return cur.getLong(0);
        } catch (Exception ignored) {
            // 取不到就在算校验值时数
        } finally {
            if (cur != null) cur.close();
        }
        return -1;
    }

    private static String sha256(ContentResolver cr, Uri uri, long size, Progress p, AtomicBoolean cancel,
                                 long[] counted) throws Exception {
        MessageDigest md = MessageDigest.getInstance("SHA-256");
        InputStream in = cr.openInputStream(uri);
        if (in == null) throw new IOException("读不了这个文件");
        long done = 0;
        int last = -1;
        try {
            byte[] buf = new byte[256 * 1024];
            int n;
            while ((n = in.read(buf)) > 0) {
                if (cancel.get()) throw new IOException("已取消");
                md.update(buf, 0, n);
                done += n;
                int pct = size > 0 ? (int) (done * 100 / size) : 0;
                if (pct != last) {
                    last = pct;
                    p.on("校验", pct);
                }
            }
        } finally {
            in.close();
        }
        if (size >= 0 && done != size) throw new IOException("文件读取不完整");
        counted[0] = done;
        StringBuilder sb = new StringBuilder();
        for (byte b : md.digest()) sb.append(String.format("%02x", b & 0xff));
        return sb.toString();
    }

    private static void readFully(InputStream in, byte[] buf, int len) throws IOException {
        int off = 0;
        while (off < len) {
            int n = in.read(buf, off, len - off);
            if (n < 0) throw new IOException("文件读取不完整");
            off += n;
        }
    }

    private static void skipFully(InputStream in, long len) throws IOException {
        while (len > 0) {
            long n = in.skip(len);
            if (n <= 0) {
                if (in.read() < 0) throw new IOException("文件读取不完整");
                n = 1;
            }
            len -= n;
        }
    }
}
