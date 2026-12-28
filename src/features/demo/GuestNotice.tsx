import "./demo.css";

export function GuestNotice({ onSignIn }: { onSignIn: () => void }) {
  return (
    <aside className="guest-notice" aria-label="게스트 안내">
      <p>게스트 기록은 서버에 저장되며, 7일간 사용하지 않거나 시작 후 30일이 지나면 삭제됩니다. 로그인하면 이 게스트 기록에 다시 접근할 수 없으니 설정에서 먼저 내보내세요.</p>
      <button onClick={onSignIn} type="button">로그인으로 이동</button>
    </aside>
  );
}
