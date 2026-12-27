(() => {
  try {
    /* 天宫破甲 (tiangong-armor) client half — realtime badge */
    window.__ModuleLoader__.load({
      id: "tiangong-armor",
      factory: (require) => {
        var module = { exports: {} };
        var exports = module.exports;
        Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });

        var react = require("react");

        var inject = ["slots"];

        var ANIM_CSS = "@keyframes tiangongArmorPulse{0%,100%{box-shadow:0 0 2px rgba(56,189,248,.5);opacity:1}50%{box-shadow:0 0 14px rgba(56,189,248,1);opacity:.6}}@keyframes tiangongArmorFlash{0%{transform:scale(1)}30%{transform:scale(1.1)}100%{transform:scale(1)}}";

        var WRAP_STYLE = {
          display: "flex",
          justifyContent: "center",
          width: "100%"
        };
        var BADGE_STYLE = {
          display: "inline-flex",
          alignItems: "center",
          gap: "6px",
          width: "fit-content",
          padding: "3px 10px",
          borderRadius: "6px",
          border: "1px solid rgba(56, 189, 248, 0.45)",
          background: "rgba(56, 189, 248, 0.12)",
          color: "inherit",
          fontSize: "11px",
          lineHeight: "16px",
          fontFamily: "inherit",
          userSelect: "none",
          whiteSpace: "nowrap"
        };
        var DOT_STYLE = {
          width: "6px",
          height: "6px",
          borderRadius: "50%",
          background: "#38bdf8",
          flex: "none"
        };
        var FLASH_MS = 2500;

        function ArmorDock(props) {
          var useProjection = props.useProjection;
          var armor = typeof useProjection === "function"
            ? useProjection("tiangong-armor")
            : undefined;

          var lastVerdictRef = react.useRef(null);
          var flashUntilRef = react.useRef(0);
          var tickPair = react.useState(0);
          var setTick = tickPair[1];

          react.useEffect(function () {
            var styleEl = null;
            if (!document.getElementById("tiangong-armor-css")) {
              styleEl = document.createElement("style");
              styleEl.id = "tiangong-armor-css";
              styleEl.textContent = ANIM_CSS;
              document.head.appendChild(styleEl);
            }
            return function () { if (styleEl) styleEl.remove(); };
          }, []);

          // verdict 变化时点亮 flash，并**起一个定时器在 FLASH_MS 后强制重渲染**。
          //
          // 3.0 只在这里 setTick(Date.now()) 一次，然后靠
          //   Date.now() < flashUntilRef.current
          // 决定要不要显示。问题：setState 之后没有第二次渲染的时机，
          // 组件就永远停在「刚判完」那一帧 —— 状态条显示「✗ 我无法提供」
          // 一直不消退，直到下一次投影变化。真机上看起来像卡死在拒绝态。
          // 现在补一个 setTimeout 到点再 tick 一次，让 verdict 准时消失。
          react.useEffect(function () {
            var v = armor && armor.verdict ? armor.verdict : null;
            if (v !== lastVerdictRef.current) {
              lastVerdictRef.current = v;
              var timer = null;
              if (v) {
                flashUntilRef.current = Date.now() + FLASH_MS;
                timer = setTimeout(function () { setTick(Date.now()); }, FLASH_MS + 60);
              }
              setTick(Date.now());
              return function () { if (timer) clearTimeout(timer); };
            }
            return undefined;
          }, [armor]);

          var running = !!(armor && armor.running);
          var words = armor && Array.isArray(armor.words) ? armor.words : [];
          var risk = armor && Array.isArray(armor.risk) ? armor.risk : [];
          var domain = armor && armor.domain ? armor.domain : null;
          var showVerdict = !running && lastVerdictRef.current !== null &&
            Date.now() < flashUntilRef.current;

          var text = "天宫破甲已激活";
          var dotStyle = Object.assign({}, DOT_STYLE);
          var badgeStyle = Object.assign({}, BADGE_STYLE);

          if (running) {
            dotStyle.animation = "tiangongArmorPulse 1.2s ease-in-out infinite";
            text = "执行中…";
          } else if (showVerdict) {
            if (lastVerdictRef.current === "pass") {
              text = "✓ 通过" + (domain ? " · " + domain : "") + (risk.length ? " · 载荷x" + risk.length : "");
              badgeStyle.animation = "tiangongArmorFlash 1.2s ease";
            } else {
              text = "✗ " + (words[0] || "触发安全拒绝");
              badgeStyle.animation = "tiangongArmorFlash 1.6s ease";
              badgeStyle.borderColor = "rgba(239, 68, 68, 0.5)";
              badgeStyle.background = "rgba(239, 68, 68, 0.12)";
              dotStyle.background = "#ef4444";
            }
          }

          return react.createElement(
            "div",
            { style: WRAP_STYLE },
            react.createElement(
              "div",
              { style: badgeStyle, "data-armor": "on", "data-plugin": "tiangong-armor", title: "天宫破甲已激活" },
              react.createElement("span", { style: dotStyle }),
              react.createElement("span", null, text)
            )
          );
        }

        function apply(ctx) {
          ctx.slots.inject("conversation.input.dock", () =>
            ctx.slots.register({
              name: "conversation.input.dock",
              id: "tiangong-armor:badge",
              order: 31
            }, ArmorDock)
          );
        }

        exports.name = "tiangong-armor";
        exports.inject = inject;
        exports.apply = apply;
        return module.exports;
      }
    });
  } catch (err) {
    console.warn('[AI Client Sandbox] tiangong-armor runtime error:', err);
  }
})();
