const SCA_PANEL_STYLE = new CSSStyleSheet();
SCA_PANEL_STYLE.replaceSync(String.raw`
:host { display: contents; }

.sca-panel {
  position: fixed;
  top: 96px;
  right: 18px;
  z-index: 2147483000;
  width: 292px;
  max-width: calc(100vw - 36px);
  max-height: calc(100vh - 130px);
  display: flex;
  flex-direction: column;
  background: rgba(20, 24, 28, 0.94);
  border: 1px solid rgba(255, 255, 255, 0.16);
  border-radius: 10px;
  box-shadow: 0 8px 28px rgba(0, 0, 0, 0.38);
  color: #f2f4f6;
  font: 12px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", "Microsoft YaHei", sans-serif;
  user-select: none;
  overflow: hidden;
}

.sca-panel.sca-collapsed .sca-body {
  display: none;
}

.sca-panel.sca-hidden {
  display: none;
}

/* 仅在折叠状态下，在标题栏显示开始/停止按钮 */
.sca-head-run {
  display: none;
  flex: none;
  padding: 2px 8px;
  white-space: nowrap;
}

.sca-panel.sca-collapsed .sca-head-run {
  display: inline-block;
}

.sca-mini {
  position: fixed;
  top: 96px;
  right: 18px;
  z-index: 2147483000;
  display: none;
  align-items: center;
  gap: 8px;
  padding: 6px 8px;
  background: rgba(20, 24, 28, 0.94);
  border: 1px solid rgba(255, 255, 255, 0.16);
  border-radius: 10px;
  box-shadow: 0 8px 28px rgba(0, 0, 0, 0.38);
  color: #f2f4f6;
  font: 12px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", "Microsoft YaHei", sans-serif;
  user-select: none;
}

.sca-panel.sca-hidden ~ .sca-mini {
  display: flex;
}

.sca-mini-label {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  cursor: move;
}

.sca-head {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 10px;
  cursor: move;
  background: linear-gradient(180deg, rgba(255, 255, 255, 0.08), rgba(255, 255, 255, 0.02));
  border-bottom: 1px solid rgba(255, 255, 255, 0.1);
}

.sca-title {
  font-weight: 600;
  font-size: 13px;
  flex: 1;
}

.sca-dot {
  flex: none;
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: #e5484d;
  box-shadow: 0 0 0 2px rgba(229, 72, 77, 0.18);
}

.sca-dot.sca-on {
  background: #30a46c;
  box-shadow: 0 0 0 2px rgba(48, 164, 108, 0.18);
}

.sca-icon-btn {
  flex: none;
  width: 24px;
  height: 24px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 1px solid rgba(255, 255, 255, 0.16);
  border-radius: 6px;
  background: rgba(255, 255, 255, 0.06);
  color: #f2f4f6;
  cursor: pointer;
  font-size: 12px;
  padding: 0;
}

.sca-icon-btn:hover {
  background: rgba(255, 255, 255, 0.14);
}

.sca-language {
  width: auto;
  padding: 0 6px;
}

.sca-body {
  padding: 10px;
  overflow-y: auto;
}

.sca-toolbar {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-bottom: 10px;
}

.sca-btn {
  border: 1px solid rgba(255, 255, 255, 0.16);
  border-radius: 6px;
  background: rgba(255, 255, 255, 0.08);
  color: #f2f4f6;
  padding: 5px 9px;
  cursor: pointer;
  font-size: 12px;
  line-height: 1.4;
}

.sca-btn:hover {
  background: rgba(255, 255, 255, 0.16);
}

.sca-btn.sca-primary {
  background: #2f6fed;
  border-color: #2f6fed;
}

.sca-btn.sca-primary:hover {
  background: #4180f6;
}

.sca-btn.sca-danger {
  background: #b42318;
  border-color: #b42318;
}

.sca-btn.sca-active {
  background: #f5a524;
  border-color: #f5a524;
  color: #1a1a1a;
  font-weight: 600;
}

.sca-hint {
  border-radius: 6px;
  padding: 6px 8px;
  margin-bottom: 8px;
  background: rgba(245, 165, 36, 0.12);
  border: 1px solid rgba(245, 165, 36, 0.35);
  color: #ffd591;
  font-size: 11px;
}

.sca-pause {
  margin: 0 0 8px;
  color: #e5a63a;
  font-size: 11px;
}

.sca-diag {
  margin-bottom: 10px;
  max-height: 168px;
  overflow-y: auto;
  border: 1px solid rgba(255, 255, 255, 0.12);
  border-radius: 6px;
  background: rgba(0, 0, 0, 0.24);
  padding: 4px 6px;
}

.sca-diag-empty {
  color: #8b96a4;
  font-size: 11px;
  padding: 8px 4px;
  line-height: 1.6;
}

.sca-diag-row {
  display: grid;
  grid-template-columns: 54px max-content minmax(0, 1fr);
  gap: 2px 5px;
  padding: 4px 2px;
  font-size: 11px;
  line-height: 1.45;
  border-bottom: 1px solid rgba(255, 255, 255, 0.06);
}

.sca-diag-row:last-child { border-bottom: none; }
.sca-diag-time { color: #7d8894; }
.sca-diag-label { font-weight: 600; }
.sca-diag-name { color: #d6dde5; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sca-diag-reason { grid-column: 2 / 4; color: #9aa4ae; overflow-wrap: anywhere; }

.sca-diag-hit .sca-diag-label { color: #4cc38a; }
.sca-diag-skip .sca-diag-label { color: #e5a63a; }
.sca-diag-error .sca-diag-label { color: #ef6b64; }

.sca-tasks {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.sca-empty {
  color: #9aa4ae;
  text-align: center;
  padding: 14px 6px;
  font-size: 12px;
}

.sca-task {
  border: 1px solid rgba(255, 255, 255, 0.12);
  border-radius: 8px;
  padding: 8px;
  background: rgba(255, 255, 255, 0.04);
}

.sca-task.sca-off {
  opacity: 0.62;
}

.sca-task-top {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-bottom: 4px;
}

.sca-task-icon {
  font-size: 14px;
  line-height: 1;
}

.sca-task-name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-weight: 600;
  font-size: 12px;
}

.sca-task-desc {
  color: #8f9aa6;
  font-size: 11px;
  margin-bottom: 6px;
  line-height: 1.45;
}

.sca-task-state {
  display: flex;
  flex-wrap: wrap;
  gap: 6px 10px;
  color: #8f9aa6;
  font-size: 11px;
  margin-bottom: 6px;
}

.sca-state { font-weight: 600; color: #8f9aa6; }
.sca-state-hit { color: #4cc38a; }
.sca-state-skip { color: #e5a63a; }
.sca-state-error { color: #ef6b64; }

.sca-gather-summary {
  color: #b6c0ca;
  font-size: 11px;
  margin: 4px 0;
}

.sca-task-opts {
  display: flex;
  flex-wrap: wrap;
  gap: 6px 12px;
  padding-top: 6px;
  border-top: 1px solid rgba(255, 255, 255, 0.08);
}

.sca-task-opts label {
  color: #b6c0ca;
  white-space: nowrap;
  font-size: 11px;
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.sca-task-opts .sca-input.sca-num {
  width: 62px;
  flex: none;
}

.sca-row {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-top: 5px;
}

.sca-row label {
  color: #b6c0ca;
  white-space: nowrap;
}

.sca-input {
  min-width: 0;
  flex: 1;
  border: 1px solid rgba(255, 255, 255, 0.16);
  border-radius: 5px;
  background: rgba(0, 0, 0, 0.28);
  color: #f2f4f6;
  padding: 4px 6px;
  font-size: 12px;
}

.sca-input.sca-num {
  max-width: 84px;
}

.sca-check {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  color: #b6c0ca;
  cursor: pointer;
  user-select: none;
}

.sca-pick-flash {
  position: fixed;
  z-index: 2147483001;
  pointer-events: none;
  border: 2px solid #f5a524;
  background: rgba(245, 165, 36, 0.18);
  border-radius: 4px;
}

.sca-toast {
  position: fixed;
  left: 50%;
  top: 24px;
  transform: translateX(-50%);
  z-index: 2147483002;
  background: rgba(20, 24, 28, 0.95);
  color: #fff;
  border: 1px solid rgba(255, 255, 255, 0.18);
  border-radius: 8px;
  padding: 8px 14px;
  font-size: 13px;
  pointer-events: none;
  box-shadow: 0 6px 20px rgba(0, 0, 0, 0.35);
}
`);
