import type { JSX, ReactNode } from "react";

// "error" is only for a blend that can't be made. Everything else that needs a look is a "caution".
export type NoticeTone = "error" | "caution";

type NoticeProps = {
  tone: NoticeTone;
  children: ReactNode;
};

// Each tone has its own shape and spoken word, so it never depends on color alone.
const TONES: Record<NoticeTone, { word: string; outline: string; mark: string; dotY: number }> = {
  error: { word: "Error", outline: "M8.3 3h7.4L21 8.3v7.4L15.7 21H8.3L3 15.7V8.3z", mark: "M12 7.5v5.5", dotY: 16.25 },
  caution: { word: "Caution", outline: "M12 3.5 21.5 20h-19z", mark: "M12 10v4.5", dotY: 17.25 }
};

export const Notice = ({ tone, children }: NoticeProps): JSX.Element => {
  const { word, outline, mark, dotY } = TONES[tone];
  return (
    <div className={`notice notice-${tone}`}>
      <svg
        className="notice-icon"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d={outline} />
        <path d={mark} />
        <circle cx="12" cy={dotY} r="1" fill="currentColor" stroke="none" />
      </svg>
      <span>
        <span className="visually-hidden">{word}: </span>
        {children}
      </span>
    </div>
  );
};
