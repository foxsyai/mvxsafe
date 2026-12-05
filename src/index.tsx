import axios from 'axios';
import ReactDOM from 'react-dom/client';
import { watchSignIn } from 'helpers/provenSignIn';
import { settleTrackedTransactions } from 'helpers/settleTrackedTransactions';
import { initApp } from 'lib';
import { App } from './App';
import { config } from './initConfig';

// sdk-dapp reads through axios with no time limit: the gas-price advice, which
// a signed-in start waits for before anything is shown (FIN-WEB-06), and which
// its login routine waits for before the sign-in is checked (FIN-WEB-01). A
// send that times out is read as an answer lost, and the network is asked.
axios.defaults.timeout = 15000;

initApp(config).then(async () => {
  // A session restored from storage is proven before anything is shown, and
  // every later one as soon as it is in the store.
  await watchSignIn();
  // After initApp: it watches the store initApp sets up.
  settleTrackedTransactions();
  ReactDOM.createRoot(document.getElementById('root')!).render(<App />);
});
