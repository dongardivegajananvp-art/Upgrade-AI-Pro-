import test from 'node:test';
import assert from 'node:assert/strict';
import { shouldReuseAuthenticatedSession } from '../src/fyers-auth.js';

test('authenticated session is reused when a valid encrypted access session is available, without requiring refresh support', () => {
  assert.equal(shouldReuseAuthenticatedSession({hasSession:true,auth:{tokenStored:true,refreshTokenStored:true}}),true);
  assert.equal(shouldReuseAuthenticatedSession({hasSession:true,auth:{tokenStored:true,refreshTokenStored:false}}),true);
  assert.equal(shouldReuseAuthenticatedSession({hasSession:false,auth:{tokenStored:true,refreshTokenStored:true}}),false);
  assert.equal(shouldReuseAuthenticatedSession({hasSession:true,auth:{tokenStored:false,refreshTokenStored:true}}),false);
});
