import { useEffect } from "react";
import { Link } from "react-router-dom";
import { exportPendingConversationAttempts, flushPendingConversationAttempts, useConversationAttemptStatus } from "./attemptOutbox";
import { useActiveProfile } from "../profile/ProfileContext";

export function ConversationAttemptSync() {
  const { id: profileId } = useActiveProfile();

  const { errorCode, pendingCount } = useConversationAttemptStatus(profileId);

  useEffect(() => {
    const flush = () => { void flushPendingConversationAttempts(profileId); };
    window.addEventListener("online", flush);
    return () => window.removeEventListener("online", flush);
  }, [profileId]);

  if (errorCode !== "demo_quota" || pendingCount === 0) return null;
  const data = encodeURIComponent(exportPendingConversationAttempts(profileId));
  return <aside className="review-sync-status" role="status">
    <span>게스트 저장 한도에 도달했습니다.</span>
    <Link to="/settings">설정에서 학습 기록 내보내기</Link>
    <a download={`hanja-pending-talk-${profileId}.json`} href={`data:application/json,${data}`}>미저장 말하기 기록 내보내기</a>
  </aside>;
}
