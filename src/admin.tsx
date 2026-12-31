import {createRoot} from 'react-dom/client'
import ServerAdmin from './ServerAdmin'

document.title='Server administration · SWG Studio'
createRoot(document.getElementById('root')!).render(<ServerAdmin/>)
