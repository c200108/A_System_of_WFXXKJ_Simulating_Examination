package cn.wfxxkj.teacher.chat;

import android.content.Context;
import android.graphics.Outline;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.view.ViewOutlineProvider;
import android.widget.FrameLayout;
import android.widget.ImageView;
import android.widget.TextView;

import cn.wfxxkj.teacher.core.io.Images;
import cn.wfxxkj.teacher.core.ui.Ui;

/** 头像：上传了头像显示图片，没有就用姓名首字 + 按名字定的颜色（和网页版同一套颜色）；群聊、频道是圆角方块 */
final class Avatar extends FrameLayout {
    private static final int[] COLORS = {0xFF2B6CFF, 0xFF7C4DFF, 0xFF16A34A, 0xFFEA580C, 0xFF0891B2, 0xFFDB2777,
            0xFFA16207, 0xFF4F46E5};

    private final TextView text;
    private final ImageView image;
    private final int size;

    Avatar(Context c, int sizeDp) {
        super(c);
        size = Ui.dp(c, sizeDp);
        text = new TextView(c);
        text.setGravity(Gravity.CENTER);
        text.setTextColor(0xFFFFFFFF);
        text.setTypeface(Typeface.DEFAULT_BOLD);
        addView(text, new LayoutParams(size, size));
        image = new ImageView(c);
        image.setScaleType(ImageView.ScaleType.CENTER_CROP);
        addView(image, new LayoutParams(size, size));
        setLayoutParams(new LayoutParams(size, size));
    }

    /** kind：user / group / channel / direct（direct 当 user） */
    void bind(String name, String avatar, String kind) {
        final boolean round = !"group".equals(kind) && !"channel".equals(kind);
        String n = name == null || name.trim().isEmpty() ? "?" : name.trim();
        int h = 0;
        for (int i = 0; i < n.length(); i++) h = h * 31 + n.charAt(i);
        int color = COLORS[(int) ((h & 0xFFFFFFFFL) % COLORS.length)];
        GradientDrawable bg = new GradientDrawable();
        bg.setColor("channel".equals(kind) ? 0xFFEA580C : color);
        if (round) bg.setShape(GradientDrawable.OVAL);
        else bg.setCornerRadius(size * 0.28f);
        text.setBackground(bg);
        boolean channel = "channel".equals(kind);
        text.setText(channel ? "📢" : n.substring(0, n.offsetByCodePoints(0, 1)));
        text.setTextSize(TypedValue.COMPLEX_UNIT_PX, size * (channel ? 0.5f : 0.42f));
        image.setOutlineProvider(new ViewOutlineProvider() {
            @Override
            public void getOutline(View v, Outline o) {
                if (round) o.setOval(0, 0, v.getWidth(), v.getHeight());
                else o.setRoundRect(0, 0, v.getWidth(), v.getHeight(), size * 0.28f);
            }
        });
        image.setClipToOutline(true);
        if (round && avatar != null && !avatar.isEmpty()) {
            image.setVisibility(VISIBLE);
            Images.load(image, "/uploads/avatars/" + avatar, size);
        } else {
            image.setVisibility(GONE);
            image.setImageDrawable(null);
        }
    }
}
