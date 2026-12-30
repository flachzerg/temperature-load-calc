import React, {useEffect, useRef, useState} from "react";
import {Paperclip, Send, Sparkles, X} from "lucide-react";
import {
  AppTooltip,
  Badge,
  Button,
  Input,
  Popover,
  PopoverContent,
  PopoverTrigger,
  Textarea,
} from "@/design-system/index.js";
import {OFFLINE_PRESETS} from "./offlinePlanner.js";

const MAX_ATTACHMENT_BYTES = 256 * 1024;

/**
 * Sole 8px-radius Composer card docked at the bottom of AgentDock.
 * Keeps BYOK API Key strictly in React useRef memory (never written to browser storage).
 * @param {{
 *   disabled?: boolean,
 *   presets?: readonly object[],
 *   byokRef?: React.MutableRefObject<{baseUrl: string, model: string, apiKey: string}>,
 *   onSubmit: (payload: {text: string, files: Array<{name: string, content: string}>}) => void,
 *   onByokStatusChange?: (status: {hasApiKey: boolean, baseUrl: string, model: string}) => void,
 * }} props
 * @returns {React.JSX.Element}
 */
export function AgentComposer({
  disabled = false,
  presets = OFFLINE_PRESETS,
  placeholder = "描述你想调整的隔框、隔热层或工况…",
  byokRef,
  onSubmit,
  onByokStatusChange,
}) {
  const internalByokRef = useRef({baseUrl: "", model: "", apiKey: ""});
  const activeByokRef = byokRef ?? internalByokRef;
  const fileInputRef = useRef(null);
  const apiKeyInputRef = useRef(null);

  const [draft, setDraft] = useState("");
  const [attachments, setAttachments] = useState([]);
  const [byokOpen, setByokOpen] = useState(false);
  const [presetOpen, setPresetOpen] = useState(false);
  const [baseUrl, setBaseUrl] = useState(() => activeByokRef.current.baseUrl);
  const [model, setModel] = useState(() => activeByokRef.current.model);
  const [hasApiKey, setHasApiKey] = useState(() => Boolean(activeByokRef.current.apiKey.trim()));

  // Scrub in-memory BYOK credentials when composer unmounts.
  useEffect(() => {
    return () => {
      if (!byokRef) {
        activeByokRef.current = {baseUrl: "", model: "", apiKey: ""};
      }
    };
  }, [activeByokRef, byokRef]);

  /** Notify parent of non-secret BYOK mode metadata only. */
  function syncByokMeta(nextBaseUrl, nextModel, nextApiKey) {
    activeByokRef.current = {
      baseUrl: nextBaseUrl,
      model: nextModel,
      apiKey: nextApiKey,
    };
    const keyPresent = Boolean(nextApiKey.trim());
    setHasApiKey(keyPresent);
    onByokStatusChange?.({
      hasApiKey: keyPresent,
      baseUrl: nextBaseUrl,
      model: nextModel,
    });
  }

  /** Clear in-memory BYOK configuration and password input value. */
  function handleClearByok() {
    setBaseUrl("");
    setModel("");
    if (apiKeyInputRef.current) apiKeyInputRef.current.value = "";
    syncByokMeta("", "", "");
  }

  /** Submit current composer text and attachments safely. */
  function submitCurrent() {
    const trimmed = draft.trim();
    if (!trimmed || disabled) return;
    const files = attachments;
    setDraft("");
    setAttachments([]);
    onSubmit?.({text: trimmed, files});
  }

  /** Intercept Enter to send while preserving Shift+Enter newlines and IME composition. */
  function handleKeyDown(event) {
    const composing = event.nativeEvent?.isComposing || event.keyCode === 229;
    if (composing) return;
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      submitCurrent();
    }
  }

  /** Read user-selected local text files into memory with size cap. */
  async function handleFileChange(event) {
    const selected = Array.from(event.target.files ?? []);
    event.target.value = "";
    if (!selected.length) return;
    const loaded = [];
    for (const file of selected) {
      if (file.size > MAX_ATTACHMENT_BYTES) continue;
      try {
        const content = await file.text();
        loaded.push({name: file.name, content});
      } catch {
        // Ignore unreadable local attachments cleanly.
      }
    }
    if (loaded.length) {
      setAttachments((prev) => [...prev, ...loaded]);
    }
  }

  /** Dispatch a built-in preset prompt immediately and close popover. */
  function handlePresetPick(preset) {
    setPresetOpen(false);
    if (disabled) return;
    onSubmit?.({text: preset.prompt, files: []});
  }

  return (
    <div className="wb-agent-composer-wrap" data-slot="agent-composer-wrap">
      <div className="wb-agent-composer" data-slot="agent-composer">
        <Textarea
          variant="composer"
          size="sm"
          rows={2}
          disabled={disabled}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={handleKeyDown}
          placeholder={placeholder}
          aria-label="AI 助手指令输入"
          data-testid="agent-composer-input"
          className="wb-agent-composer-input"
        />

        {attachments.length > 0 && (
          <div className="wb-agent-composer-files" data-slot="agent-composer-files">
            {attachments.map((file, idx) => (
              <Badge key={`${file.name}-${idx}`} variant="secondary" size="sm" className="wb-agent-file-chip">
                <span>{file.name}</span>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  aria-label={`移除附件 ${file.name}`}
                  onClick={() => setAttachments((prev) => prev.filter((_, i) => i !== idx))}
                >
                  <X className="size-2.5" aria-hidden="true" />
                </Button>
              </Badge>
            ))}
          </div>
        )}

        <div className="wb-agent-composer-bar">
          <Popover open={byokOpen} onOpenChange={setByokOpen}>
            <AppTooltip label={hasApiKey ? "BYOK 配置（密钥仅内存）" : "离线模式（可配置 BYOK）"} side="top">
              <PopoverTrigger asChild>
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  data-slot="agent-mode-trigger"
                  data-testid="agent-mode-trigger"
                  aria-label="配置离线或自定义模型"
                >
                  <span
                    className="wb-agent-dot"
                    data-tone={hasApiKey ? "pass" : undefined}
                    aria-hidden="true"
                  />
                  <span>{hasApiKey ? "自定义模型" : "离线"}</span>
                </Button>
              </PopoverTrigger>
            </AppTooltip>
            <PopoverContent
              side="top"
              align="start"
              className="w-72 p-3"
              data-slot="agent-byok-popover"
              data-testid="agent-byok-popover"
            >
              <div className="grid gap-2.5">
                <div className="flex items-center justify-between gap-2">
                  <strong className="text-[length:var(--wb-text-sm)] font-semibold text-[var(--wb-ink-primary)]">
                    模型连接配置
                  </strong>
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    data-testid="agent-byok-clear"
                    onClick={handleClearByok}
                  >
                    清除
                  </Button>
                </div>

                <div className="wb-agent-byok-field">
                  <span className="wb-agent-byok-label">接口地址</span>
                  <Input
                    type="text"
                    size="sm"
                    value={baseUrl}
                    autoComplete="off"
                    spellCheck={false}
                    placeholder="https://api.openai.com/v1"
                    aria-label="接口地址"
                    onChange={(e) => {
                      const next = e.target.value;
                      setBaseUrl(next);
                      syncByokMeta(next, model, activeByokRef.current.apiKey);
                    }}
                  />
                </div>

                <div className="wb-agent-byok-field">
                  <span className="wb-agent-byok-label">模型名称</span>
                  <Input
                    type="text"
                    size="sm"
                    value={model}
                    autoComplete="off"
                    spellCheck={false}
                    placeholder="gpt-4.1-mini"
                    aria-label="模型名称"
                    onChange={(e) => {
                      const next = e.target.value;
                      setModel(next);
                      syncByokMeta(baseUrl, next, activeByokRef.current.apiKey);
                    }}
                  />
                </div>

                <div className="wb-agent-byok-field">
                  <span className="wb-agent-byok-label">API 密钥（仅本次会话有效）</span>
                  <Input
                    ref={apiKeyInputRef}
                    type="password"
                    size="sm"
                    defaultValue={activeByokRef.current.apiKey}
                    autoComplete="off"
                    spellCheck={false}
                    placeholder="sk-…"
                    aria-label="API 密钥"
                    data-testid="agent-byok-apikey"
                    onChange={(e) => {
                      syncByokMeta(baseUrl, model, e.target.value);
                    }}
                  />
                </div>

                <p className="wb-agent-byok-note">
                  密钥仅在当前会话有效，刷新页面后自动清空，不会保存到本地。
                </p>
              </div>
            </PopoverContent>
          </Popover>

          {presets.length > 0 && (
          <Popover open={presetOpen} onOpenChange={setPresetOpen}>
            <AppTooltip label="内置快捷指令" side="top">
              <PopoverTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  aria-label="打开快捷指令"
                  data-testid="agent-presets-trigger"
                >
                  <Sparkles className="size-3.5" aria-hidden="true" />
                </Button>
              </PopoverTrigger>
            </AppTooltip>
            <PopoverContent
              side="top"
              align="start"
              className="w-72 p-2"
              data-slot="agent-presets-popover"
            >
              <div className="wb-agent-preset-list">
                {presets.map((preset) => (
                  <Button
                    key={preset.id}
                    type="button"
                    variant="outline"
                    size="xs"
                    className="wb-agent-preset-btn"
                    onClick={() => handlePresetPick(preset)}
                  >
                    <span className="wb-agent-preset-label">{preset.label}</span>
                  </Button>
                ))}
              </div>
            </PopoverContent>
          </Popover>
          )}

          <Input
            ref={fileInputRef}
            type="file"
            multiple
            accept=".txt,.json,.csv,.md,text/plain,application/json"
            aria-label="上传文本附件"
            className="wb-agent-sr-file"
            onChange={handleFileChange}
          />
          <AppTooltip label="添加本地文本附件" side="top">
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              disabled={disabled}
              aria-label="添加本地文本附件"
              onClick={() => fileInputRef.current?.click()}
            >
              <Paperclip className="size-3.5" aria-hidden="true" />
            </Button>
          </AppTooltip>

          <span className="wb-agent-composer-spacer" />

          <AppTooltip label="发送指令（Enter）" side="top">
            <Button
              type="button"
              variant="default"
              size="icon-xs"
              disabled={disabled || !draft.trim()}
              aria-label="发送指令"
              data-testid="agent-send-btn"
              onClick={submitCurrent}
            >
              <Send className="size-3" aria-hidden="true" />
            </Button>
          </AppTooltip>
        </div>
      </div>
    </div>
  );
}
