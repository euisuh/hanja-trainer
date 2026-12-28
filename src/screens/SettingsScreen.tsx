/* oxlint-disable anti-slop/require-safety-comment-for-type-assertion -- Existing inline CSS variable bridge is typed at the JSX boundary. */
import { useState, type CSSProperties } from "react";
import { useNavigate } from "react-router-dom";
import { DailyGoal } from "../features/settings/DailyGoal";
import { OnyomiScript } from "../features/settings/OnyomiScript";
import { ShortcutSheet } from "../features/settings/ShortcutSheet";
import { SoundSetting } from "../features/settings/SoundSetting";
import { TrackToggles } from "../features/settings/TrackToggles";
import { ProfileSettings } from "../features/settings/ProfileSettings";
import { useSettings } from "../features/settings/useSettings";
import { useActiveProfile } from "../features/profile/ProfileContext";
import { PinSettings } from "../features/pin/PinSettings";
import { shareBackup } from "../platform/shareBackup";
import { apiClient } from "../lib/apiClient";
import { trackThemes } from "../features/tracks/trackTheme";
import type { Track } from "../../shared/types";
import "../features/pin/pin.css";
import "../features/settings/settings.css";

export function SettingsScreen() {
  const navigate = useNavigate();
  const settings = useSettings();
  const { isGuest } = useActiveProfile();
  const [retestError, setRetestError] = useState("");
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState("");
  const [oversizedBackup, setOversizedBackup] = useState<string | null>(null);
  const [backupWarning, setBackupWarning] = useState(false);
  const [importStatus, setImportStatus] = useState<"idle" | "pending" | "done" | "error">("idle");
  async function restoreLearningData(file: File) {
    setImportStatus("pending");
    try {
      await settings.flush();
      await apiClient.importLearningData(file);
      settings.retry();
      setImportStatus("done");
    } catch { setImportStatus("error"); }
  }
  async function downloadLearningData() {
    setExporting(true);
    setExportError("");
    try {
      if (oversizedBackup !== null) {
        await shareBackup(oversizedBackup);
        setOversizedBackup(null);
        return;
      }
      setBackupWarning(false);
      const { json, restoreLimitExceeded } = await apiClient.exportLearningData();
      setBackupWarning(restoreLimitExceeded);
      if (restoreLimitExceeded) setOversizedBackup(json);
      else await shareBackup(json);
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") return;
      setExportError("학습 기록을 내보내지 못했습니다. 다시 시도해 주세요.");
    } finally {
      setExporting(false);
    }
  }
  async function startRetest(track: Track) {
    try {
      await settings.flush();
      navigate("/placement", { state: { track } });
    } catch {
      setRetestError("트랙 설정을 저장하지 못했습니다. 다시 시도해 주세요.");
    }
  }
  if (!settings.ready) return <p>설정을 불러오는 중…</p>;
  if (settings.error) return <section className="settings-screen"><h1>설정</h1><p role="alert">설정을 불러오지 못했습니다. {settings.error}</p><button onClick={settings.retry} type="button">다시 시도</button></section>;
  return (
    <section className="settings-screen">
      <h1>설정</h1>
      {settings.saveError && <div className="settings-save-error" role="alert"><span>설정을 저장하지 못했습니다. {settings.saveError}</span><button onClick={settings.retrySave} type="button">저장 다시 시도</button></div>}
      <div className="settings-layout">
        <div className="settings-controls">
          <section className="settings-group">
            <h2 className="settings-group__title">학습</h2>
            <TrackToggles enabled={settings.enabledTracks} onToggle={settings.toggle} />
            <OnyomiScript onChange={settings.setOnyomiScript} value={settings.onyomiScript} />
            <DailyGoal goal={settings.dailyGoal} onChange={settings.setGoal} />
          </section>
          <section className="settings-group">
            <h2 className="settings-group__title">소리</h2>
            <SoundSetting onChange={settings.setSoundMode} value={settings.soundMode} />
          </section>
          <section className="settings-group">
            <h2 className="settings-group__title">계정</h2>
            <section className="settings-card settings-card--action placement-retest">
              <header>레벨 다시 측정</header>
              <div>
                {settings.enabledTracks.map((track) => {
                  const theme = trackThemes[track];
                  return <button key={track} onClick={() => void startRetest(track)} style={{ "--settings-accent": theme.accent, "--settings-accent-text": theme.accentText, "--settings-soft": theme.soft } as CSSProperties} type="button"><span lang={theme.lang}>{theme.label}</span><small>15문항</small></button>;
                })}
              </div>
              <p>커리큘럼별 시작 레벨만 새 결과로 갱신합니다.</p>
              {retestError && <p role="alert">{retestError}</p>}
            </section>
            <button className="settings-about-link" disabled={exporting} onClick={() => void downloadLearningData()} type="button">{exporting ? "학습 기록 준비 중…" : oversizedBackup !== null ? "복원할 수 없는 백업 내보내기" : "학습 기록 내보내기"}</button>
            {backupWarning && <p role="alert">이 백업은 16 MiB 한도를 초과하여 앱에서 복원할 수 없습니다.</p>}
            {isGuest ? <p>백업은 일반 프로필에서 가져올 수 있습니다.</p> : <label>학습 기록 가져오기 <input accept=".json,application/json" disabled={importStatus === "pending"} type="file" onChange={(event) => {
              const file = event.currentTarget.files?.[0];
              event.currentTarget.value = "";
              if (file) void restoreLearningData(file);
            }} /></label>}
            {importStatus === "done" && <p role="status">학습 기록을 가져왔습니다.</p>}
            {importStatus === "error" && <p role="alert">학습 기록을 가져오지 못했습니다. 백업 파일과 가져오기 한도(16 MiB)를 확인해 주세요.</p>}
            {exportError && <p role="alert">{exportError}</p>}
            <PinSettings />
            {settings.isAdmin && <ProfileSettings />}
            <button className="settings-about-link" onClick={() => navigate("/about")} type="button">이 앱에 대해</button>
          </section>
        </div>
        <ShortcutSheet />
      </div>
    </section>
  );
}
