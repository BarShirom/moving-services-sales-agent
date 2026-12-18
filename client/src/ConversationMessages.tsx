import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import type { DemoSnapshot } from './api';
import { AgentIcon, Icon } from './Icon';

export function AgentBubble({ children }: { children: ReactNode }) {
  return (
    <div className="turn">
      <AgentIcon />
      <div className="bubble">
        <span className="name">סוכן ההובלות</span>
        {children}
      </div>
    </div>
  );
}

// Preserve full server responses, including acknowledgements and owner questions.
export function ConversationMessages({
  messages,
  quote,
}: {
  messages: DemoSnapshot['lead']['messages'];
  quote?: DemoSnapshot['quote'];
}) {
  const amount =
    quote && ['SENT', 'ACCEPTED'].includes(quote.status) ? quote.approvedAmount.toLocaleString('he-IL') + ' ₪' : '';
  return (
    <>
      {messages.map(message => {
        const out = message.sender === 'CUSTOMER';
        const human = message.sender === 'HUMAN';
        const start = human && amount ? message.text.indexOf(amount) : -1;
        return (
          <div className={'message turn ' + (out ? 'out' : human ? 'human' : 'agent')} key={message.id}>
            {human ? (
              <span className="botIcon">
                <Icon name="shop" />
              </span>
            ) : (
              !out && <AgentIcon />
            )}
            <div className="bubble">
              <span className="name">{out ? 'לקוח' : human ? 'בעל העסק' : 'סוכן ההובלות'}</span>
              <bdi className="message-text">
                {start < 0 ? (
                  message.text
                ) : (
                  <>
                    {message.text.slice(0, start)}
                    <strong className="offer" dir="rtl">
                      {amount}
                    </strong>
                    {message.text.slice(start + amount.length)}
                  </>
                )}
              </bdi>
              {out && (
                <span className="tick">
                  <Icon name="tick" />
                </span>
              )}
            </div>
          </div>
        );
      })}
    </>
  );
}

/** Follow the bottom only while the reader is there. Never scroll the document. */
export function Transcript({ lastId, busy, children }: { lastId?: string; busy: boolean; children: ReactNode }) {
  const log = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  const size = useRef({ width: 0, height: 0, content: 0 });
  const [unread, setUnread] = useState(false);
  function latest() {
    following.current = true;
    setUnread(false);
    if (log.current) log.current.scrollTop = log.current.scrollHeight;
  }
  useLayoutEffect(() => {
    if (following.current) latest();
    else if (lastId) setUnread(true);
  }, [lastId]);
  useLayoutEffect(() => {
    if (!window.ResizeObserver) return;
    const observer = new window.ResizeObserver(() => {
      const area = log.current;
      if (!area) return;
      size.current = { width: area.clientWidth, height: area.clientHeight, content: area.scrollHeight };
      if (following.current) latest();
    });
    observer.observe(log.current!);
    observer.observe(log.current!.firstElementChild!);
    return () => observer.disconnect();
  }, []);
  return (
    <div className="transcript">
      <div
        ref={log}
        className="scroll message-area"
        id="conversation"
        tabIndex={0}
        role="log"
        aria-label="שיחת הלקוח עם הסוכן"
        aria-live="polite"
        aria-busy={busy}
        onScroll={event => {
          const area = event.currentTarget;
          // Scroll anchoring can fire before ResizeObserver during viewport or keyboard changes.
          const { width, height, content } = size.current;
          if (
            following.current &&
            width &&
            (area.clientWidth !== width || area.clientHeight !== height || area.scrollHeight !== content)
          )
            return;
          following.current = area.scrollHeight - area.clientHeight - area.scrollTop < 28;
          if (following.current) setUnread(false);
        }}
      >
        <div className="turns">{children}</div>
      </div>
      {unread && (
        <button
          type="button"
          className="new-messages"
          onClick={() => {
            latest();
            log.current?.focus({ preventScroll: true });
          }}
        >
          הודעות חדשות ↓
        </button>
      )}
    </div>
  );
}
