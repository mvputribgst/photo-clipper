import firebaseRulesPlugin from '@firebase/eslint-plugin-security-rules';

const recommended = firebaseRulesPlugin.configs['flat/recommended'];

export default [
  {
    ignores: ['dist/**/*', 'node_modules/**/*', 'src/**/*', 'scripts/**/*', 'server.ts', '*.js', '*.ts'],
  },
  ...(Array.isArray(recommended) ? recommended : [recommended]),
];
