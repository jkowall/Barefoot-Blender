import type { JSX } from "react";
import { Callout } from "barefoot-design";

// "error" is only for a blend that can't be made. Everything else that needs a look is a "caution".
export type NoticeTone = "error" | "caution";

type NoticeProps = {
  tone: NoticeTone;
  /** Goes above the message. An error always has one. */
  title?: string;
  /** Has a screen reader read it out when it appears, for a message that answers a button press. */
  announce?: boolean;
  children: string;
};

export const Notice = ({ tone, title, announce = false, children }: NoticeProps): JSX.Element => {
  const heading = title ?? (tone === "error" ? "This blend can't be made" : undefined);
  return (
    <div className="notice">
      <Callout tone={tone === "error" ? "alert" : "caution"} title={heading ?? children} announce={announce}>
        {heading === undefined ? undefined : children}
      </Callout>
    </div>
  );
};
