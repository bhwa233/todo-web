import dayjs from 'dayjs';
import utc from 'dayjs/plugin/utc';

dayjs.extend(utc);

export function formatTime(value?: string | number) {
  if (!value) return '';
  const raw = String(value).trim();
  const date = /^\d+$/.test(raw)
    ? dayjs(Number(raw) * (raw.length === 10 ? 1000 : 1))
    : dayjs(raw);
  if (!date.isValid()) return '';
  const minutes = dayjs().diff(date, 'minute');
  if (minutes < 1) return '刚刚更新';
  if (minutes < 60) return `${minutes}分钟前更新`;
  if (minutes < 1440) return `${Math.floor(minutes / 60)}小时前更新`;
  return date.utcOffset(8).format('M月D日');
}
