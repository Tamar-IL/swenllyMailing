import type { FormStatus as Status } from '../../lib/forms.ts';
import { forms as t } from '../../i18n/index.ts';

/** A word with a mark of its own shape: open, paused, closed. Never colour alone. */
export const FormStatus = ({ status }: { status: Status }) => <span className={`form-status form-status--${status}`} title={t.status[status].meaning}>{t.status[status].word}</span>;
