import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import "./landing.css";

const specimen = [
  { track: "kr", glyph: "學", reading: "학", label: "Korean Hanja", lang: "ko" },
  { track: "jp", glyph: "学", reading: "ガク", label: "Japanese Kanji", lang: "ja" },
  { track: "cn", glyph: "学", reading: "xué", label: "Chinese Hanzi", lang: "zh" },
] as const;

const koreanFeatures = [
  { title: "간격 반복 복습", body: "FSRS 알고리즘이 잊을 때가 된 글자를 골라 복습 순서를 정합니다." },
  { title: "Talk 모드", body: "장면별 일본어 회화 문장을 소리 내어 말하며 연습합니다." },
  { title: "통계", body: "연속 학습일, 하루 목표, 트랙별 숙달도를 한 화면에서 봅니다." },
] as const;

const englishFeatures = [
  { title: "Spaced repetition", body: "FSRS schedules characters when they are due for review." },
  { title: "Talk mode", body: "Practice speaking Japanese aloud in everyday situations." },
  { title: "Progress", body: "See your study streak, daily goal, and mastery by track." },
];

export const trackIntros = [
  { path: "/hanja", title: "Learn Korean Hanja", description: "Already read Kanji or Hanzi? Compare their shared meanings with Korean Hanja readings." },
  { path: "/kanji", title: "Learn Japanese Kanji", description: "Already read Hanja or Hanzi? Compare their shared meanings with Japanese Kanji readings." },
  { path: "/hanzi", title: "Learn Chinese Hanzi", description: "Already read Hanja or Kanji? Compare their shared meanings with Mandarin readings." },
];

type LandingProps = {
  onDemo: () => Promise<void>;
  onSignIn: () => void;
  intro?: (typeof trackIntros)[number];
};

export function Landing({ onDemo, onSignIn, intro }: LandingProps) {
  const [pending, setPending] = useState(false);
  const [english, setEnglish] = useState(Boolean(intro));
  const features = english ? englishFeatures : koreanFeatures;

  useEffect(() => {
    const previous = document.documentElement.lang;
    document.documentElement.lang = english ? "en" : "ko";
    return () => { document.documentElement.lang = previous; };
  }, [english]);

  async function tryDemo() {
    setPending(true);
    try {
      await onDemo();
    } catch {
      // The sign-in screens repeat the guest option and show why it failed on retry.
      onSignIn();
    } finally {
      setPending(false);
    }
  }

  return (
    <main className="landing">
      <header className="landing__brand">漢字 Trainer</header>
      <section className="landing__hero" aria-labelledby="landing-title">
        <div className="landing__intro">
          <h1 id="landing-title">{english ? intro?.title ?? "One character, three readings" : "한 글자, 세 발음"}</h1>
          <p>{english ? intro?.description ?? "Study Korean Hanja, Japanese Kanji, and Chinese Hanzi side by side." : "한국 한자, 일본 한자, 중국 한자를 같은 글자 하나로 나란히 배웁니다."}</p>
          {english && <p>Practice screens use Korean.</p>}
          <div className="landing__actions">
            <button className="landing__primary" disabled={pending} onClick={() => void tryDemo()} type="button" lang="en">Continue as guest</button>
            <button className="landing__secondary" onClick={onSignIn} type="button" lang="en">Sign in</button>
          </div>
        </div>
        <ul className="landing__specimen" aria-label={english ? "Three readings of 學" : "學 한 글자의 세 가지 읽기"}>
          {specimen.map((item) => (
            <li data-track={item.track} key={item.track}>
              <span className="landing__glyph" lang={item.lang}>{item.glyph}</span>
              <strong lang={item.lang}>{item.reading}</strong>
              <span>{item.label}</span>
            </li>
          ))}
        </ul>
      </section>
      <ul className="landing__features">
        {features.map((feature) => (
          <li key={feature.title}>
            <h2>{feature.title}</h2>
            <p>{feature.body}</p>
          </li>
        ))}
      </ul>
      <footer>
        <button lang={english ? "ko" : "en"} onClick={() => setEnglish(!english)} type="button">{english ? "한국어" : "English"}</button>
        <nav aria-label={english ? "Study tracks" : "학습 트랙"} className="landing__links" lang="en">
          {trackIntros.map((track) => <Link key={track.path} to={track.path}>{track.title}</Link>)}
        </nav>
      </footer>
    </main>
  );
}
