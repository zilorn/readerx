/**
 * 离开阅读页后的听书悬浮窗：回到原书、上一句 / 下一句、暂停、设置、折叠与关闭。
 * 折叠后只剩一枚小浮球（点击展开），关闭即停止听书；两者都是 SVG 图标按钮。
 * 阅读页自己的悬浮球在场时不显示，避免两套控制叠在一起。
 */
import { Show, createEffect, createSignal, on } from "solid-js";
import { useLocation, useNavigate } from "@solidjs/router";
import { bookMetaById } from "../lib/books";
import { hanText } from "../lib/hanDisplay";
import { t } from "../lib/i18n";
import { isDesktopShell } from "../lib/platform";
import { isTabRoute } from "../shell/routes";
import { showToast } from "../lib/toast";
import {
  globalTtsPlayer,
  ttsPlayingInOpenReader,
  ttsSessionBookId,
} from "../lib/ttsSession";
import { TtsSheet } from "./TtsSheet";
import {
  ChevronDownIcon,
  CloseIcon,
  HeadphonesIcon,
  PauseIcon,
  PlayIcon,
  SettingsIcon,
  SkipBackIcon,
  SkipForwardIcon,
} from "./icons";

export function TtsNowPlaying() {
  const navigate = useNavigate();
  const location = useLocation();
  const player = globalTtsPlayer();
  const [settingsOpen, setSettingsOpen] = createSignal(false);
  const [collapsed, setCollapsed] = createSignal(false);
  const [prewarmText, setPrewarmText] = createSignal<string | null>(null);
  const visible = () => player.status() !== "stopped" && !ttsPlayingInOpenReader();
  const aboveTabs = () => !isDesktopShell() && isTabRoute(location.pathname);
  const bookTitle = () => {
    const id = ttsSessionBookId();
    return id ? hanText(bookMetaById(id)?.title ?? "") : "";
  };

  // 新的听书会话开始（停止 → 起播 / 换书）时重新展开，不把上一回的折叠带给新书
  createEffect(on(
    () => player.status(),
    (status, prev) => {
      if (status !== "stopped" && prev === "stopped") setCollapsed(false);
    },
    { defer: true },
  ));

  async function prewarm(): Promise<void> {
    if (prewarmText() !== null) return;
    setPrewarmText(t("reader.prewarmPreparing"));
    const done = await player.warmBook((current, total) => {
      setPrewarmText(`${current} / ${total}`);
    });
    setPrewarmText(null);
    if (done > 0) showToast(t("reader.prewarmDone", { count: done }));
  }

  /** 悬浮窗 / 折叠浮球共用的底部避让：桌面贴底，手机避开底部 Tab 与安全区 */
  const bottomClass = () => ({
    "bottom-4": isDesktopShell(),
    "bottom-[calc(12px+env(safe-area-inset-bottom))]": !isDesktopShell() && !aboveTabs(),
    "bottom-[calc(58px+max(env(safe-area-inset-bottom),20px))]": !isDesktopShell() && aboveTabs(),
  });

  return (
    <Show when={visible()}>
      <>
      <Show
        when={!collapsed()}
        fallback={
          <button
            type="button"
            class="absolute right-3 z-40 grid h-12 w-12 place-items-center rounded-full border border-border bg-surface/95 text-accent shadow-[0_8px_28px_rgb(0_0_0/0.22)] backdrop-blur-md transition-[scale] duration-100 active:scale-90"
            classList={bottomClass()}
            aria-label={t("tts.now.expand")}
            onClick={() => setCollapsed(false)}
          >
            <HeadphonesIcon size={22} />
            <span
              class="absolute right-0.5 top-0.5 h-2.5 w-2.5 rounded-full border-2 border-surface"
              classList={{
                "bg-accent": player.status() === "playing" || player.status() === "loading",
                "bg-text-3": player.status() !== "playing" && player.status() !== "loading",
              }}
              aria-hidden="true"
            />
          </button>
        }
      >
        <div
          class="absolute inset-x-3 z-40 mx-auto flex max-w-[520px] items-center gap-1 rounded-2xl border border-border bg-surface/95 py-1 pl-3 pr-1 shadow-[0_8px_28px_rgb(0_0_0/0.22)] backdrop-blur-md"
          classList={bottomClass()}
        >
          <button
            type="button"
            class="min-w-0 flex-1 py-1 text-left"
            aria-label={t("tts.now.open")}
            onClick={() => {
              const id = ttsSessionBookId();
              if (id) navigate(`/book/${id}`);
            }}
          >
            <div class="truncate text-[13px] font-semibold text-text">{bookTitle()}</div>
            <div class="truncate text-[11px] text-text-2">
              {player.focus()?.chapterTitle || ""}
            </div>
          </button>
          <button
            type="button"
            class="grid h-9 w-9 flex-none place-items-center rounded-full text-text-2 active:bg-surface-2"
            aria-label={t("tts.bubble.prev")}
            onClick={() => player.prev()}
          >
            <SkipBackIcon size={18} />
          </button>
          <button
            type="button"
            class="grid h-10 w-10 flex-none place-items-center rounded-full bg-accent text-on-accent"
            aria-label={player.status() === "playing" || player.status() === "loading" ? t("tts.bubble.pause") : t("tts.bubble.play")}
            onClick={() => player.togglePlay()}
          >
            <Show
              when={player.status() === "playing" || player.status() === "loading"}
              fallback={<PlayIcon size={18} class="translate-x-[1px]" />}
            >
              <PauseIcon size={18} />
            </Show>
          </button>
          <button
            type="button"
            class="grid h-9 w-9 flex-none place-items-center rounded-full text-text-2 active:bg-surface-2"
            aria-label={t("tts.bubble.next")}
            onClick={() => player.next()}
          >
            <SkipForwardIcon size={18} />
          </button>
          <button
            type="button"
            class="grid h-9 w-9 flex-none place-items-center rounded-full text-text-2 active:bg-surface-2"
            aria-label={t("tts.sheet.title")}
            onClick={() => setSettingsOpen(true)}
          >
            <SettingsIcon size={17} />
          </button>
          <button
            type="button"
            class="grid h-9 w-9 flex-none place-items-center rounded-full text-text-2 active:bg-surface-2"
            aria-label={t("tts.now.collapse")}
            onClick={() => setCollapsed(true)}
          >
            <ChevronDownIcon size={17} />
          </button>
          <button
            type="button"
            class="grid h-9 w-9 flex-none place-items-center rounded-full text-text-2 active:bg-surface-2"
            aria-label={t("tts.now.stop")}
            onClick={() => player.stop()}
          >
            <CloseIcon size={16} />
          </button>
        </div>
      </Show>
      <TtsSheet
        open={settingsOpen()}
        engine={player.engine}
        configId={player.configId}
        rate={player.rate}
        voiceId={player.voice}
        timerMode={player.timerMode}
        timerMinutes={player.timerMinutes}
        timerFinishChapter={player.timerFinishChapter}
        timerRemainSec={player.timerRemainSec}
        onEngine={(engine) => player.setEngine(engine)}
        onConfig={(configId) => player.setConfig(configId)}
        onRate={(rate) => player.setRate(rate)}
        onVoice={(voiceId) => player.setVoice(voiceId)}
        onTimer={(mode, minutes) => player.setTimer(mode, minutes)}
        onTimerFinishChapter={player.setTimerFinishChapter}
        prewarmText={prewarmText}
        onPrewarmBook={() => void prewarm()}
        onStop={() => player.stop()}
        onClose={() => setSettingsOpen(false)}
      />
      </>
    </Show>
  );
}
