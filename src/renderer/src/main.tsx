import { createRoot } from 'react-dom/client';
import { App } from './App';
import '@fontsource/chakra-petch/500.css';
import '@fontsource/chakra-petch/600.css';
import '@fontsource/chakra-petch/700.css';
import './styles.css';

createRoot(document.getElementById('root')!).render(<App />);
