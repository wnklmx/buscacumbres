import { createRoot } from 'react-dom/client';
import App from './App';
import ReferenceView from './ReferenceView';
import './styles.css';

const root = document.getElementById('root');
if (root) {
  const params = new URLSearchParams(window.location.search);
  const isReference = params.has('ref');
  createRoot(root).render(isReference ? <ReferenceView /> : <App />);
}
