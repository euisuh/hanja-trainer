import { useState } from "react";
import { shareBackup } from "../../platform/shareBackup";
import { Link } from "react-router-dom";
import { useActiveProfile } from "../profile/ProfileContext";
import { discardRejectedSummaries, exportPendingSummaries, exportRejectedSummaries, useSessionSummaryStatus } from "./useSessionSummary";

export function SessionSummaryStatus() {
  const [exportFailed, setExportFailed] = useState(false);
  const { id: profileId } = useActiveProfile();
  const { errorCode, pendingCount, pendingFailed, rejectedCount, retry, storageFailed } = useSessionSummaryStatus();
  if (pendingCount === 0 && rejectedCount === 0) return null;

  const quotaReached = errorCode === "demo_quota";

  async function downloadRecords(includePending = false) {
    setExportFailed(false);
    try {
      const records = includePending ? exportPendingSummaries(profileId) : exportRejectedSummaries(profileId);
      await shareBackup(records, `hanja-${includePending ? "pending" : "rejected"}-session-summaries-${profileId}.json`);
    } catch {
      setExportFailed(true);
    }
  }

  function discardRejected() {
    if (window.confirm("보관 중인 저장 실패 결과를 삭제할까요? 내보내지 않은 결과는 복구할 수 없습니다.")) discardRejectedSummaries(profileId);
  }

  return (
    <aside aria-live="polite" className="review-sync-status session-summary-status" role="status">
      <span>
        {exportFailed && "기록을 내보내지 못했습니다. 다시 시도해 주세요. "}
      {storageFailed && "기기에 저장할 수 없습니다. 페이지를 닫기 전에 미저장 학습 결과을 내보내세요. "}
        {quotaReached && "게스트 저장 한도에 도달했습니다. " }
        {!quotaReached && pendingCount > 0 && (pendingFailed ? `학습 결과를 저장하지 못했습니다 · ${pendingCount}` : `학습 결과 저장 중 · ${pendingCount}`)}
        {pendingCount > 0 && rejectedCount > 0 && " "}
        {rejectedCount > 0 && `저장할 수 없는 학습 결과를 ${rejectedCount}건 보관 중입니다.`}
        {errorCode && <code>{errorCode}</code>}
      </span>
      {pendingFailed && !quotaReached && pendingCount > 0 && <button onClick={retry} type="button">저장 다시 시도</button>}
      {quotaReached && <Link to="/settings">설정에서 학습 기록 내보내기</Link>}
      {(quotaReached || storageFailed) && <button onClick={() => downloadRecords(true)} type="button">미저장 학습 결과 내보내기</button>}
      {rejectedCount > 0 && <button onClick={() => downloadRecords()} type="button">결과 내보내기</button>}
      {rejectedCount > 0 && <button onClick={discardRejected} type="button">보관 결과 삭제</button>}
    </aside>
  );
}
