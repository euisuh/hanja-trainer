import { useState } from "react";
import { shareBackup } from "../../platform/shareBackup";
import { Link } from "react-router-dom";
import { useActiveProfile } from "../profile/ProfileContext";
import { discardRejectedReviews, exportPendingReviews, exportRejectedReviews, useReviewSyncStatus } from "./useAnswerSubmit";

export function ReviewSyncStatus() {
  const [exportFailed, setExportFailed] = useState(false);
  const { id: profileId } = useActiveProfile();
  const { pendingCount, rejectedCount, failed, errorCode, retry, storageFailed } = useReviewSyncStatus();
  if (pendingCount === 0 && rejectedCount === 0) return null;

  const quotaReached = errorCode === "demo_quota";

  async function downloadRecords(includePending = false) {
    setExportFailed(false);
    try {
      const records = includePending ? exportPendingReviews(profileId) : exportRejectedReviews(profileId);
      await shareBackup(records, `hanja-${includePending ? "pending" : "rejected"}-reviews-${profileId}.json`);
    } catch {
      setExportFailed(true);
    }
  }

  function discardRejected() {
    if (window.confirm("보관 중인 저장 실패 기록을 삭제할까요? 내보내지 않은 기록은 복구할 수 없습니다.")) {
      discardRejectedReviews(profileId);
    }
  }

  return (
    <aside aria-live="polite" className="review-sync-status" role="status">
      <span>
        {exportFailed && "기록을 내보내지 못했습니다. 다시 시도해 주세요. "}
      {storageFailed && "기기에 저장할 수 없습니다. 페이지를 닫기 전에 미저장 학습 기록을 내보내세요. "}
        {quotaReached && "게스트 저장 한도에 도달했습니다. " }
        {!quotaReached && pendingCount > 0 && (failed ? `학습 기록 ${pendingCount}건의 저장을 다시 시도합니다. ` : `학습 기록 ${pendingCount}건을 동기화 중입니다. `)}
        {rejectedCount > 0 && `저장하지 못한 학습 기록 ${rejectedCount}건을 보관 중입니다.`}
        {errorCode && <code>{errorCode}</code>}
      </span>
      {failed && !quotaReached && pendingCount > 0 && <button onClick={retry} type="button">지금 재시도</button>}
      {rejectedCount > 0 && <details><summary>보관 기록 살펴보기</summary><pre>{exportRejectedReviews(profileId)}</pre></details>}
      {quotaReached && <Link to="/settings">설정에서 학습 기록 내보내기</Link>}
      {(quotaReached || storageFailed) && <button onClick={() => downloadRecords(true)} type="button">미저장 학습 기록 내보내기</button>}
      {rejectedCount > 0 && <button onClick={() => downloadRecords()} type="button">기록 내보내기</button>}
      {rejectedCount > 0 && <button onClick={discardRejected} type="button">보관 기록 삭제</button>}
    </aside>
  );
}
