// isolateProxyEnv() clears an operator's settings and keeps the suite's: the directory where
// files reserve their ports, and the session presence pulse off.

import { isolateProxyEnv } from './helpers/offline-proxy.mjs';

let pass = 0, fail = 0;
const check = (name, cond, detail) => {
  if (cond) { console.log(`  OK ${name}`); pass++; }
  else { console.log(`  FAIL ${name} :: ${detail}`); fail++; }
};

Object.assign(process.env, { DARIO_TEST_PORT_DIR: '/reserved', DARIO_PRESENCE: '1', DARIO_MODEL: 'opus', OPENAI_BASE_URL: 'http://127.0.0.1:1' });
isolateProxyEnv();
check('the port reservation directory is kept', process.env.DARIO_TEST_PORT_DIR === '/reserved', process.env.DARIO_TEST_PORT_DIR);
check('the presence pulse is off, whatever was set', process.env.DARIO_PRESENCE === '0', process.env.DARIO_PRESENCE);
check('other settings are gone', !('DARIO_MODEL' in process.env) && !('OPENAI_BASE_URL' in process.env), `${process.env.DARIO_MODEL} ${process.env.OPENAI_BASE_URL}`);
delete process.env.DARIO_PRESENCE;
isolateProxyEnv();
check('and off when nothing was set', process.env.DARIO_PRESENCE === '0', process.env.DARIO_PRESENCE);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
