import type { DemoSnapshot } from './api';
import { Icon, ItemIcon } from './Icon';
import { describedItem, itemLabel } from './leadPresentation';
import { sizeLabels } from './displayFormatting';

type Move = DemoSnapshot['lead']['moveDetails'];

export function localDate(date: string) {
  return date.split('-').reverse().join('/');
}

export function shortItem(items: Move['items'], index: number) {
  const { type, sizeCategory, quantity, description } = items[index];
  const name = itemLabel(items, index);
  const size = sizeCategory && sizeLabels[sizeCategory];
  const feminine = ['bed', 'washing_machine', 'dresser'].includes(type ?? '');
  const adjective = size && feminine && sizeCategory !== 'FOUR_DOOR' ? size + 'ה' : size;
  return [quantity && (quantity !== 1 || type === 'box') ? quantity : '', describedItem(name, description), adjective].filter(Boolean).join(' ');
}

function Stop({ point, pickup }: { point: Move['pickup']; pickup?: boolean }) {
  const { address, city, floor, elevator } = point;
  const access = [floor !== null && 'קומה ' + floor, elevator !== null && (elevator ? 'עם מעלית' : 'בלי מעלית')]
    .filter(Boolean)
    .join(' ');
  return (
    <>
      <Icon name={pickup ? 'dot' : 'pin'} className="place" />
      <div className="address">
        <b>
          {pickup ? 'איסוף' : 'פריקה'}
          {city && (
            <>
              {' '}
              · <bdi>{city}</bdi>
            </>
          )}
        </b>
        <small>{[address, access].filter(Boolean).join(', ') || 'מחכים לכתובת ולפרטי הגישה'}</small>
      </div>
    </>
  );
}

export function MoveSummary({ move }: { move: Move }) {
  return (
    <section className="summary">
      <h3>פרטי ההובלה</h3>
      {!!move.items.length && (
        <div className="items">
          {move.items.map((item, index) => (
            <div className="item" key={index}>
              <ItemIcon type={item.type} />
              <span>{shortItem(move.items, index)}</span>
            </div>
          ))}
        </div>
      )}
      <div className="rule" />
      <div className="route">
        <Stop point={move.pickup} pickup />
        <Stop point={move.dropoff} />
      </div>
      {(move.requestedDate || move.requestedTime) && (
        <>
          <div className="rule" />
          <div className="tag">
            <Icon name="date" />
            <span>
              מועד מבוקש ·{' '}
              <bdi dir="ltr">
                <b>{[move.requestedDate && localDate(move.requestedDate), move.requestedTime].filter(Boolean).join(' · ')}</b>
              </bdi>
            </span>
          </div>
        </>
      )}
    </section>
  );
}
