// 游戏画面的结构：引擎按 data-tg 找元素、自己改内容，所以整块交给引擎，不让 Vue 管
export default `
<div class="gstage" data-tg="gframe" data-skin="fun">
         <!-- 选游戏放在画面外的上方，不挡画面 -->
         <div class="gtop"><div class="pnl gseg" data-tg="gchips" role="tablist" aria-label="选择游戏"></div></div>
         <div class="gview" data-tg="gwrap">
          <canvas data-tg="cvgl"></canvas><canvas data-tg="cv2d" hidden></canvas><canvas data-tg="cv3d" hidden></canvas><canvas data-tg="cvvec" hidden></canvas>
          <div class="fx" data-tg="fx"></div>

          <!-- 画面右上角：演示、设置按钮（TqGame 用 Vue 放进来） -->
          <div class="ov-top"><div class="grow"></div><div class="gtools" data-tg="tools"></div></div>

          <div class="pnl gbar" data-tg="gbar"><span data-tg="gbarL">体力</span><i><b data-tg="gbarF"></b></i><em data-tg="gbarR"></em></div>
          <div class="combo" data-tg="combo" hidden><b data-tg="comboN">0</b><span data-tg="comboT">连击</span></div>
          <div class="pnl toast" data-tg="toast" hidden></div>
          <div class="banner" data-tg="banner"></div>

          <div class="settle" data-tg="settle" hidden></div>
          <div class="loading" data-tg="loading"><div class="spin"></div>素材加载中</div>
          <!-- 画面左下角：v1（贴图版）/ v2（3D 版）切换，尽量小，练习中锁住 -->
          <div class="pnl gver" data-tg="gver" title="切换画面版本：v1 贴图版 / v2 3D 版"><button type="button" aria-label="上一版">‹</button><span>v2</span><button type="button" aria-label="下一版">›</button></div>
          <div class="ghint" data-tg="hint" hidden><b>画藏在黑幕后面</b>点「开始」打字，每打对一个字就揭开一块</div>
         </div>
          <div class="dock" data-tg="dock">
            <div class="gauge">
              <svg viewBox="0 0 44 44"><circle class="trk" cx="22" cy="22" r="19"/><circle class="val" data-tg="hb-speed" cx="22" cy="22" r="19"/><circle class="tick" data-tg="tgtTick" cx="22" cy="22" r="19"/></svg>
              <b data-tg="h-speed">0</b><span>速度 · 目标 <i data-tg="h-tgt">60</i></span>
            </div>
            <div class="gauge">
              <svg viewBox="0 0 44 44"><circle class="trk" cx="22" cy="22" r="19"/><circle class="val" data-tg="hb-acc" cx="22" cy="22" r="19"/></svg>
              <b data-tg="h-acc">100%</b><span>正确率</span>
            </div>
            <div class="track">
              <div class="trow"><span class="mood" data-tg="mood">准备出发</span><span class="tprog" data-tg="h-prog">0%</span></div>
              <div class="rail"><i data-tg="hb-prog"></i><div class="nodes" data-tg="stars"></div></div>
            </div>
            <div class="gauge">
              <svg viewBox="0 0 44 44"><circle class="trk" cx="22" cy="22" r="19"/><circle class="val" data-tg="hb-left" cx="22" cy="22" r="19"/></svg>
              <b data-tg="h-left">03:00</b><span>剩余时间</span>
            </div>
          </div>
        </div>
`
