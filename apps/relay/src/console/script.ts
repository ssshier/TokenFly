import { CONSOLE_JS_CORE } from './script-core.ts';
import { CONSOLE_JS_VIEWS } from './script-views.ts';
import { CONSOLE_JS_ACTIONS } from './script-actions.ts';

export const CONSOLE_JS = `(() => {${CONSOLE_JS_CORE}${CONSOLE_JS_VIEWS}${CONSOLE_JS_ACTIONS}})();`;
