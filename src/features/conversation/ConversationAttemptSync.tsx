import { useState } from "react";
import { shareBackup } from "../../platform/shareBackup";
import { Link } from "react-router-dom";
import { discardRejectedConversationAttempts, exportPendingConversationAttempts, exportRejectedConversationAttempts, retryPendingConversationAttempts, useConversationAttemptStatus } from "./attemptOutbox";
import { useActiveProfile } from "../profile/ProfileContext";

export function ConversationAttemptSync() {
  const [exportFailed, setExportFailed] = useState(false);
  const { id: profileId } = useActiveProfile();
  const { errorCode, pendingCount, pendingFailed, rejectedCount, storageFailed } = useConversationAttemptStatus(profileId);
  const quotaReached = errorCode === "demo_quota";
  if (!storageFailed && rejectedCount === 0 && !(pendingCount > 0 && (pendingFailed || quotaReached))) return null;

  async function downloadRecords(pending: boolean) {
    setExportFailed(false);
    try {
      const records = pending ? exportPendingConversationAttempts(profileId) : exportRejectedConversationAttempts(profileId);
      await shareBackup(records, `hanja-${pending ? "pending" : "rejected"}-talk-${profileId}.json`);
    } catch {
      setExportFailed(true);
    }
  }

  function discardRejected() {
    if (window.confirm("보관 중인 저장 실패 기록을 삭제할까요? 내보내지 않은 기록은 복구할 수 없습니다.")) {
      discardRejectedConversationAttempts(profileId);
    }
  }

  return <aside className="review-sync-status" role="status">
    <span>
      {exportFailed && "기록을 내보내지 못했습니다. 다시 시도해 주세요. "}
      {storageFailed && "기기에 저장할 수 없습니다. 페이지를 닫기 전에 말하기 기록을 내보내세요. "}
      {quotaReached && "게스트 저장 한도에 도달했습니다. "}
      {pendingFailed && !quotaReached && pendingCount > 0 && `말하기 기록 ${pendingCount}건의 저장을 다시 시도합니다. `}
      {rejectedCount > 0 && `저장하지 못한 말하기 기록 ${rejectedCount}건을 보관 중입니다.`}
    </span>
    {!quotaReached && pendingCount > 0 && <button onClick={() => retryPendingConversationAttempts(profileId)} type="button">지금 재시도</button>}
    {quotaReached && <Link to="/settings">설정에서 학습 기록 내보내기</Link>}
    {pendingCount > 0 && <button onClick={() => downloadRecords(true)} type="button">미저장 말하기 기록 내보내기</button>}
    {rejectedCount > 0 && <button onClick={() => downloadRecords(false)} type="button">보관 기록 내보내기</button>}
    {rejectedCount > 0 && <button onClick={discardRejected} type="button">보관 기록 삭제</button>}
  </aside>;
}
