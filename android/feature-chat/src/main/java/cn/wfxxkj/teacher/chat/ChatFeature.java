package cn.wfxxkj.teacher.chat;

import cn.wfxxkj.teacher.core.nav.Screen;

/**
 * 模块入口：实时通讯（服务端 2.36.0）。和网页版教师端「教学 → 实时通讯」对应：
 * 会话列表（置顶、免打扰、未读数）、私聊 / 群聊 / 只读频道，文字、表情、图片、文件、引用回复、@、转发、
 * 编辑、撤回、删除，已读回执；APP 在前台时 {@link ChatCenter} 长轮询收新消息、弹系统通知。
 */
public final class ChatFeature {
    private ChatFeature() {}

    public static Screen home() {
        return new ConvListScreen();
    }
}
