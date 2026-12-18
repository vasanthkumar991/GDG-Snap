/** @type {import('vite').UserConfig} */
export default {
  worker: { format: 'es' },
  build: { target: ['chrome107', 'edge107', 'safari16'] },
};
