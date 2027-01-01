import {createRoot} from 'react-dom/client'
import ServerAdmin from './ServerAdmin'

document.title='Server administration · SWG Tools'
createRoot(document.getElementById('root')!).render(<ServerAdmin/>)
