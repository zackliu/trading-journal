import { useEffect, useRef, useState } from 'react';
import type { AiAccessSettings, AiAccessStatus, AiPromptTemplate } from '../../../shared/aiAccess';
import {
  HIGHLIGHT_ACCENTS,
  HIGHLIGHT_STYLES,
  isHexColor,
  type AppearanceSettings,
  type HighlightAccent,
  type HighlightStyle,
} from '../../../shared/appearance';
import { highlightAccentCss } from '../editor/highlight';
import { HighlightPreview } from './HighlightPreview';
import { Icon } from './icons';
import { useOverlay } from './overlays';

const STYLE_COPY: Record<HighlightStyle, { name: string; hint: string }> = {
  pulse: { name: '脉冲光环', hint: '光环落定在标注上，向外泛出两圈涟漪' },
  focus: { name: '对焦框', hint: '四角括号向内合拢，像相机对焦' },
  trace: { name: '流转描边', hint: '一点光绕行一周描出轮廓，再整圈亮起' },
  halo: { name: '柔光晕', hint: '边界外的一层柔和光晕，最安静' },
};

const ACCENT_COPY: Record<HighlightAccent, string> = {
  azure: '蔚蓝',
  amber: '琥珀',
  teal: '青碧',
  violet: '紫罗兰',
  rose: '玫瑰',
};

type CandleSide = 'up' | 'down';

const CANDLE_SIDES: readonly CandleSide[] = ['up', 'down'];

const CANDLE_COPY: Record<CandleSide, { name: string; key: 'candleUpColor' | 'candleDownColor'; fallback: string }> = {
  up: { name: '阳线', key: 'candleUpColor', fallback: '#26a69a' },
  down: { name: '阴线', key: 'candleDownColor', fallback: '#ef5350' },
};

/** Chromium's screen colour sampler; not yet in the bundled DOM typings. */
type EyeDropperCtor = new () => { open: () => Promise<{ sRGBHex: string }> };

const EyeDropperApi = (window as unknown as { EyeDropper?: EyeDropperCtor }).EyeDropper;

interface Props {
  dataDir: string | null;
  busy: boolean;
  error: string | null;
  appearance: AppearanceSettings;
  onChangeAppearance: (appearance: AppearanceSettings) => void;
  onChange: () => void;
  onReveal: () => void;
  onClose: () => void;
}

/**
 * App-level settings (Home → Settings → General). Three pages, all of them machine-local rather than
 * journal data: where the journal data folder lives, how the derived browse highlight is painted, and
 * the read-only AI Access companion. Changing the folder points the app at the new location as-is (no
 * copy of existing data) and reloads; the app-config file that remembers these choices lives separately
 * under the OS user-data folder.
 */
export function GeneralSettingsDialog({
  dataDir,
  busy,
  error,
  appearance,
  onChangeAppearance,
  onChange,
  onReveal,
  onClose,
}: Props): JSX.Element {
  const [activePage, setActivePage] = useState<'general' | 'appearance' | 'ai'>('general');
  const [replayKey, setReplayKey] = useState(0);
  const [aiStatus, setAiStatus] = useState<AiAccessStatus | null>(null);
  const [aiSettings, setAiSettings] = useState<AiAccessSettings | null>(null);
  const [aiBusy, setAiBusy] = useState(false);
  const [aiError, setAiError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [confirmFullRead, setConfirmFullRead] = useState(false);
  const [sampling, setSampling] = useState<CandleSide | null>(null);
  const samplingRef = useRef(false);
  const appearanceRef = useRef(appearance);
  appearanceRef.current = appearance;
  // While the eyedropper is open, Escape belongs to it (cancel the pick), never to closing Settings.
  useOverlay(() => {
    if (!samplingRef.current) onClose();
  });

  const setCandleColor = (side: CandleSide, color: string | null): void => {
    const next: AppearanceSettings = { ...appearanceRef.current };
    if (color) next[CANDLE_COPY[side].key] = color;
    else delete next[CANDLE_COPY[side].key];
    onChangeAppearance(next);
  };

  // The dialog and its backdrop are hidden while sampling so the user can click a candle on the
  // screenshot behind it and the sample is not tinted by the backdrop.
  const sampleCandleColor = async (side: CandleSide): Promise<void> => {
    if (!EyeDropperApi || samplingRef.current) return;
    samplingRef.current = true;
    setSampling(side);
    try {
      // Let the hidden dialog actually paint away first, or the first sample can still hit it.
      await nextFrame();
      await nextFrame();
      const { sRGBHex } = await new EyeDropperApi().open();
      const color = normalizeSampledColor(sRGBHex);
      if (color) setCandleColor(side, color);
    } catch {
      // AbortError: the user pressed Escape — leave the colour unchanged.
    } finally {
      samplingRef.current = false;
      setSampling(null);
    }
  };

  useEffect(() => {
    let alive = true;
    const refresh = async (): Promise<void> => {
      try {
        const status = await window.api.getAiAccessStatus();
        if (alive) setAiStatus(status);
      } catch (loadError) {
        if (alive) setAiError(messageOf(loadError));
      }
    };
    void Promise.all([refresh(), window.api.getAiAccessSettings().then((settings) => alive && setAiSettings(settings))]);
    const timer = window.setInterval(() => void refresh(), 1_000);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, []);

  const runAiAction = async (action: () => Promise<AiAccessStatus>): Promise<void> => {
    setAiBusy(true);
    setAiError(null);
    setCopied(false);
    try {
      setAiStatus(await action());
    } catch (actionError) {
      setAiError(messageOf(actionError));
      setAiStatus(await window.api.getAiAccessStatus());
    } finally {
      setAiBusy(false);
    }
  };

  const saveAiSettings = async (): Promise<void> => {
    if (!aiSettings) return;
    setAiBusy(true);
    setAiError(null);
    try {
      setAiSettings(await window.api.saveAiAccessSettings(aiSettings));
      setAiStatus(await window.api.getAiAccessStatus());
    } catch (saveError) {
      setAiError(messageOf(saveError));
    } finally {
      setAiBusy(false);
    }
  };

  const copyConfig = async (): Promise<void> => {
    setAiError(null);
    try {
      await window.api.copyAiHttpConfig();
      setCopied(true);
    } catch (copyError) {
      setAiError(messageOf(copyError));
    }
  };

  const updatePrompt = (id: string, patch: Partial<AiPromptTemplate>): void => {
    setAiSettings((current) =>
      current
        ? { ...current, prompts: current.prompts.map((prompt) => (prompt.id === id ? { ...prompt, ...patch } : prompt)) }
        : current,
    );
  };

  const duplicatePrompt = (source: AiPromptTemplate): void => {
    setAiSettings((current) => {
      if (!current) return current;
      const existing = new Set(current.prompts.map((prompt) => prompt.id));
      let index = 1;
      let id = `${source.id}_copy`;
      while (existing.has(id)) id = `${source.id}_copy_${++index}`;
      return {
        ...current,
        prompts: [
          ...current.prompts,
          { ...source, id, title: `${source.title} copy`, source: 'custom', arguments: source.arguments.map((arg) => ({ ...arg })) },
        ],
      };
    });
  };

  const addPrompt = (): void => {
    setAiSettings((current) => {
      if (!current) return current;
      const existing = new Set(current.prompts.map((prompt) => prompt.id));
      let index = 1;
      let id = 'custom_prompt';
      while (existing.has(id)) id = `custom_prompt_${++index}`;
      return {
        ...current,
        prompts: [
          ...current.prompts,
          {
            id,
            title: 'Custom prompt',
            description: 'A journal workflow I want my agent to follow.',
            enabled: true,
            body: 'Read the Agent Guide first, then use the available read-only tools and cite the Entry evidence you used.',
            arguments: [],
            source: 'custom',
          },
        ],
      };
    });
  };

  const aiOn = aiStatus?.state === 'on';
  const aiTransitioning = aiStatus?.state === 'starting' || aiStatus?.state === 'stopping' || aiBusy;

  return (
    <div
      className={`modal${sampling ? ' modal--sampling' : ''}`}
      data-testid="general-settings"
      onMouseDown={() => onClose()}
    >
      <div className="modal__panel settings general-settings" onMouseDown={(e) => e.stopPropagation()}>
        <header className="settings__head">
          <h2>Settings</h2>
          <button type="button" className="settings__close" aria-label="Close" data-testid="general-close" onClick={onClose}>
            <Icon name="back" />
          </button>
        </header>

        <div className="settings__pages" role="tablist" aria-label="Settings pages">
          <button
            type="button"
            role="tab"
            aria-selected={activePage === 'general'}
            aria-controls="settings-page-general"
            className="settings__page-tab"
            data-testid="settings-tab-general"
            onClick={() => setActivePage('general')}
          >
            General
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activePage === 'appearance'}
            aria-controls="settings-page-appearance"
            className="settings__page-tab"
            data-testid="settings-tab-appearance"
            onClick={() => setActivePage('appearance')}
          >
            Appearance
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activePage === 'ai'}
            aria-controls="settings-page-ai"
            className="settings__page-tab"
            data-testid="settings-tab-ai"
            onClick={() => setActivePage('ai')}
          >
            AI
          </button>
        </div>

        <div className="general" data-active-page={activePage}>
          {activePage === 'general' ? (
          <section className="general__section" id="settings-page-general" role="tabpanel" data-testid="settings-page-general">
            <h3 className="general__section-title">Journal data</h3>
            <div className="general__label">复盘数据文件夹</div>
            <div className="general__path" data-testid="general-path">
              {dataDir ?? '（未设置）'}
            </div>

            <div className="general__actions">
              <button type="button" className="settings__btn" data-testid="general-change" disabled={busy} onClick={onChange}>
                {busy ? '切换中…' : '更换文件夹…'}
              </button>
              <button type="button" className="general__btn" data-testid="general-reveal" disabled={busy || !dataDir} onClick={onReveal}>
                在资源管理器中打开
              </button>
            </div>
            {error ? <p className="general__error">{error}</p> : null}

            <p className="general__note">
              更换后应用会直接使用新文件夹里的数据（不会复制旧数据），并重新加载。若把数据放在 OneDrive
              等同步目录，请避免在两台机器上同时打开，以免同步过程中损坏数据。
            </p>
          </section>
          ) : null}

          {activePage === 'appearance' ? (
          <section
            className="general__section"
            id="settings-page-appearance"
            role="tabpanel"
            data-testid="settings-page-appearance"
          >
            <h3 className="general__section-title">Tag highlight</h3>
            <p className="general__note general__note--lead">
              从某个分类桶打开一条复盘时，携带该标签的标注会被短暂点亮。它只是渲染层的瞬时效果——不改动画面、不写入复盘、不进缩略图。
            </p>

            <div className="hlpreview">
              <HighlightPreview appearance={appearance} replayKey={replayKey} />
              <button
                type="button"
                className="hlpreview__replay"
                data-testid="highlight-replay"
                onClick={() => setReplayKey((key) => key + 1)}
              >
                <Icon name="undo" /> 重放
              </button>
            </div>

            <div className="general__label">效果</div>
            <div className="hlstyles" role="radiogroup" aria-label="Highlight style">
              {HIGHLIGHT_STYLES.map((style) => (
                <button
                  type="button"
                  role="radio"
                  key={style}
                  className="hlstyle"
                  aria-checked={appearance.highlightStyle === style}
                  data-testid={`highlight-style-${style}`}
                  onClick={() => {
                    onChangeAppearance({ ...appearance, highlightStyle: style });
                    setReplayKey((key) => key + 1);
                  }}
                >
                  <span className="hlstyle__name">{STYLE_COPY[style].name}</span>
                  <span className="hlstyle__hint">{STYLE_COPY[style].hint}</span>
                </button>
              ))}
            </div>

            <div className="general__label">颜色</div>
            <div className="hlaccents" role="radiogroup" aria-label="Highlight accent">
              {HIGHLIGHT_ACCENTS.map((accent) => (
                <button
                  type="button"
                  role="radio"
                  key={accent}
                  className="hlaccent"
                  aria-checked={appearance.highlightAccent === accent}
                  title={ACCENT_COPY[accent]}
                  data-testid={`highlight-accent-${accent}`}
                  onClick={() => {
                    onChangeAppearance({ ...appearance, highlightAccent: accent });
                    setReplayKey((key) => key + 1);
                  }}
                >
                  <span className="hlaccent__dot" style={{ background: highlightAccentCss(accent) }} />
                  {ACCENT_COPY[accent]}
                </button>
              ))}
            </div>

            <h3 className="general__section-title general__section-title--spaced">Candle magnet</h3>
            <div className="candlecolors">
              {CANDLE_SIDES.map((side) => {
                const copy = CANDLE_COPY[side];
                const color = appearance[copy.key];
                return (
                  <div
                    key={side}
                    className="candlecolor"
                    data-testid={`candle-color-${side}`}
                    data-color={color ?? 'auto'}
                  >
                    <label className="candlecolor__swatch" title={`调整${copy.name}颜色`}>
                      <span
                        className={`candlecolor__candle${color ? '' : ' candlecolor__candle--auto'}`}
                        style={color ? { color } : undefined}
                      />
                      <input
                        type="color"
                        className="candlecolor__input"
                        data-testid={`candle-color-${side}-input`}
                        value={color ?? copy.fallback}
                        onChange={(event) => {
                          const value = event.target.value.toLowerCase();
                          if (isHexColor(value)) setCandleColor(side, value);
                        }}
                      />
                    </label>
                    <span className="candlecolor__text">
                      <span className="candlecolor__name">{copy.name}</span>
                      <span className={`candlecolor__value${color ? '' : ' candlecolor__value--auto'}`}>
                        {color ?? '自动识别'}
                      </span>
                    </span>
                    {EyeDropperApi ? (
                      <button
                        type="button"
                        className="candlecolor__btn"
                        title={`从图表上吸取${copy.name}颜色`}
                        aria-label={`从图表上吸取${copy.name}颜色`}
                        data-testid={`candle-color-${side}-pick`}
                        disabled={sampling !== null}
                        onClick={() => void sampleCandleColor(side)}
                      >
                        <Icon name="eyedropper" />
                      </button>
                    ) : null}
                    {color ? (
                      <button
                        type="button"
                        className="candlecolor__btn candlecolor__btn--quiet"
                        title="恢复自动识别"
                        aria-label={`${copy.name}恢复自动识别`}
                        data-testid={`candle-color-${side}-auto`}
                        onClick={() => setCandleColor(side, null)}
                      >
                        <Icon name="close" />
                      </button>
                    ) : null}
                  </div>
                );
              })}
            </div>
            <p className="general__note general__note--hint">
              绘图时按住 Alt，端点会吸附到 K 线的高低点与实体边缘；用吸管从图表上取色，吸附最精确。
            </p>

            <p className="general__note">这些设置保存在本机的应用配置里，不属于复盘数据，也不会随日志文件夹同步。</p>
          </section>
          ) : null}

          {activePage === 'ai' ? (
          <section
            className="general__section ai-access"
            id="settings-page-ai"
            role="tabpanel"
            data-state={aiStatus?.state ?? 'loading'}
            data-testid="ai-access"
          >
            <div className="ai-access__head">
              <div>
                <h3 className="general__section-title">AI Access</h3>
                <p className="ai-access__sub">Local, optional, permanently read-only MCP access</p>
              </div>
              <span className={`ai-access__status ai-access__status--${aiStatus?.state ?? 'off'}`} data-testid="ai-access-status">
                {aiStatus?.state === 'on'
                  ? `On · ${aiStatus.clientCount} client${aiStatus.clientCount === 1 ? '' : 's'}`
                  : aiStatus?.state ?? 'Loading'}
              </span>
            </div>

            {aiStatus?.endpoint ? <div className="general__path ai-access__endpoint">{aiStatus.endpoint}</div> : null}

            {!aiStatus?.disclosureAccepted ? (
              <label className="ai-access__disclosure">
                <input
                  type="checkbox"
                  checked={confirmFullRead}
                  onChange={(event) => setConfirmFullRead(event.target.checked)}
                  data-testid="ai-access-confirm"
                />
                <span>
                  While AI Access is on, any client using the copied local configuration can read this entire journal,
                  including text and chart images, and may send it to its model provider.
                </span>
              </label>
            ) : (
              <p className="ai-access__grant">AI Access On means full read of this journal, including text and images.</p>
            )}

            <div className="general__actions ai-access__actions">
              {aiOn ? (
                <button
                  type="button"
                  className="settings__btn"
                  data-testid="ai-access-stop"
                  disabled={aiTransitioning}
                  onClick={() => void runAiAction(() => window.api.stopAiAccess())}
                >
                  Stop
                </button>
              ) : (
                <button
                  type="button"
                  className="settings__btn"
                  data-testid="ai-access-start"
                  disabled={aiTransitioning || (!aiStatus?.disclosureAccepted && !confirmFullRead)}
                  onClick={() => void runAiAction(() => window.api.startAiAccess(confirmFullRead))}
                >
                  {aiStatus?.state === 'starting' ? 'Starting…' : 'Start'}
                </button>
              )}
              <button
                type="button"
                className="general__btn"
                data-testid="ai-access-copy-http"
                disabled={!aiOn || aiTransitioning}
                onClick={() => void copyConfig()}
              >
                {copied ? 'Copied Copilot config' : 'Copy Copilot config'}
              </button>
              <button
                type="button"
                className="general__btn general__btn--quiet"
                data-testid="ai-access-reset-key"
                disabled={aiTransitioning}
                onClick={() => void runAiAction(() => window.api.resetAiAccessKey())}
              >
                Reset access key
              </button>
            </div>

            <div className="ai-access__steps" data-testid="ai-access-steps">
              <h4>Connect GitHub Copilot in VS Code</h4>
              <ol>
                <li>Start AI Access, then click <strong>Copy Copilot config</strong>.</li>
                <li>In VS Code, open the Command Palette and run <strong>MCP: Open User Configuration</strong>.</li>
                <li>Merge the copied <code>trading-journal</code> server under <code>servers</code>, then save.</li>
                <li>Run <strong>MCP: List Servers</strong>, start <code>trading-journal</code>, and approve its tools.</li>
                <li>Open Copilot Chat in Agent mode and choose a Trading Journal prompt or ask it to inspect a review.</li>
              </ol>
              <p>Keep Trading Journal open and AI Access On. Stop immediately revokes the endpoint and all sessions.</p>
            </div>

            <div className="ai-access__editor">
              <div className="ai-access__editor-head">
                <div>
                  <h4>Agent Guide（图表解读指南）</h4>
                  <p>这里保存长期有效的个人图表约定。默认指南已包含常见三图布局、入场标记和每 3 根 bar 编号方式。</p>
                </div>
                <button type="button" className="general__btn" disabled={!aiSettings || aiTransitioning} onClick={() => void saveAiSettings()}>
                  Save AI settings
                </button>
              </div>
              <textarea
                data-testid="ai-agent-guide"
                value={aiSettings?.guide ?? ''}
                disabled={!aiSettings || aiTransitioning}
                onChange={(event) => setAiSettings((current) => (current ? { ...current, guide: event.target.value } : current))}
                spellCheck={false}
              />
            </div>

            <div className="ai-access__prompts">
              <div className="ai-access__editor-head">
                <div>
                  <h4>Prompt Library</h4>
                  <p>Enabled prompts are exposed through MCP <code>prompts/list</code> and <code>prompts/get</code>.</p>
                </div>
                <button type="button" className="general__btn" disabled={!aiSettings || aiTransitioning} onClick={addPrompt}>
                  Add prompt
                </button>
              </div>
              <div className="ai-access__prompt-list">
                {aiSettings?.prompts.map((prompt) => (
                  <details className="ai-prompt" key={prompt.id} data-testid={`ai-prompt-${prompt.id}`}>
                    <summary>
                      <input
                        type="checkbox"
                        checked={prompt.enabled}
                        onClick={(event) => event.stopPropagation()}
                        onChange={(event) => updatePrompt(prompt.id, { enabled: event.target.checked })}
                        aria-label={`Enable ${prompt.title}`}
                      />
                      <span>{prompt.title}</span>
                      <code>{prompt.id}</code>
                    </summary>
                    <div className="ai-prompt__body">
                      <label>
                        Title
                        <input value={prompt.title} onChange={(event) => updatePrompt(prompt.id, { title: event.target.value })} />
                      </label>
                      <label>
                        Description
                        <input
                          value={prompt.description}
                          onChange={(event) => updatePrompt(prompt.id, { description: event.target.value })}
                        />
                      </label>
                      <label>
                        Markdown body
                        <textarea value={prompt.body} onChange={(event) => updatePrompt(prompt.id, { body: event.target.value })} />
                      </label>
                      <div className="general__actions">
                        <button type="button" className="general__btn" onClick={() => duplicatePrompt(prompt)}>
                          Duplicate
                        </button>
                        {prompt.source === 'custom' ? (
                          <button
                            type="button"
                            className="general__btn general__btn--danger"
                            onClick={() =>
                              setAiSettings((current) =>
                                current ? { ...current, prompts: current.prompts.filter((item) => item.id !== prompt.id) } : current,
                              )
                            }
                          >
                            Delete
                          </button>
                        ) : null}
                      </div>
                    </div>
                  </details>
                ))}
              </div>
            </div>

            {aiStatus && aiStatus.recentActivity.length > 0 ? (
              <div className="ai-access__activity">
                <h4>Recent activity</h4>
                {aiStatus.recentActivity.map((item, index) => (
                  <div key={`${item.at}-${index}`}>
                    <time>{new Date(item.at).toLocaleTimeString()}</time>
                    <span>{item.client}</span>
                    <code>{item.operation}</code>
                    <b data-outcome={item.outcome}>{item.outcome}</b>
                  </div>
                ))}
              </div>
            ) : null}
            {aiError || aiStatus?.error ? <p className="general__error">{aiError ?? aiStatus?.error}</p> : null}
          </section>
          ) : null}
        </div>
      </div>
    </div>
  );
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** The eyedropper's sample as lowercase `#rrggbb`, or null when it is not an opaque sRGB colour. */
function nextFrame(): Promise<void> {
  return new Promise((resolve) => requestAnimationFrame(() => resolve()));
}

function normalizeSampledColor(raw: string): string | null {
  const value = raw.trim().toLowerCase();
  if (isHexColor(value)) return value;
  const rgb = /^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*(?:,\s*[\d.]+\s*)?\)$/.exec(value);
  if (!rgb) return null;
  const channels = rgb.slice(1, 4).map(Number);
  if (channels.some((channel) => channel > 255)) return null;
  return `#${channels.map((channel) => channel.toString(16).padStart(2, '0')).join('')}`;
}
