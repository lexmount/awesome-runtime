import browser from 'lexmount:browser';
import { tool, string, object, save, handle, forget, base64, png } from './tools.mjs';

tool('browser_list', 'List cloud browser sessions', {}, { options: object }, ({ options }) => browser.list(options));
for (const method of ['create', 'get']) {
  tool('browser_' + method, method === 'create' ? 'Create a cloud browser' : 'Attach to a cloud browser',
    method === 'get' ? { sessionId: string } : {}, { options: object },
    async ({ sessionId, options }) => {
      const session = method === 'get' ? await browser.get(sessionId, options) : await browser.create(options);
      return { handle: save('browser', session), sessionId: session.sessionId };
    });
}
tool('browser_destroy', 'Destroy a cloud browser by session ID', { sessionId: string }, { options: object },
  ({ sessionId, options }) => browser.destroy(sessionId, options));

const actions = {
  getInfo: ['Read session metadata', {}],
  targets: ['List page targets', {}],
  keepalive: ['Poll session state over time', {}],
  destroy: ['Close the browser session', {}],
  openUrl: ['Navigate the selected page', { url: string }],
  eval: ['Evaluate a JavaScript expression in the page', { expression: string }],
  waitSelector: ['Wait for a CSS selector', { selector: string }],
  waitText: ['Wait for page text', { text: string }],
  click: ['Click an element by CSS selector', { selector: string }],
  fill: ['Fill a field by CSS selector', { selector: string, value: string }],
  screenshot: ['Capture a PNG screenshot', {}],
  pdf: ['Export the page as a PDF', {}],
  snapshot: ['Read page text, HTML and interactive elements', {}],
  raw: ['Call a browser protocol method', { method: string }],
};
for (const [method, [description, parameters]] of Object.entries(actions)) {
  tool('browser_session_' + method, description, { handle: string, ...parameters },
    method === 'raw' ? { options: object, params: object } : { options: object },
    async ({ handle: id, options, ...args }) => {
      const session = handle(id, 'browser');
      const positional = Object.keys(parameters).map(key => args[key]);
      if (method === 'raw') positional.push(args.params);
      const result = await session[method](...positional, options);
      if (method === 'destroy') forget(id);
      if (method === 'screenshot') return { [png]: base64(result) };
      return result;
    });
}
tool('browser_session_release', 'Release the local browser handle', { handle: string }, {}, ({ handle: id }) => {
  handle(id, 'browser');
  forget(id);
});
