import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'

import '@extraschool/ui/styles.css'
import './app.css'
import './styles/list.css'
import './styles/overview.css'
import './styles/setup.css'
import './styles/students.css'
import './styles/entries.css'
import './styles/evaluate.css'
import './styles/humancheck.css'
import './styles/search.css'

import { App } from './App'
import { startErrorReporting } from './errorReporting'

// Off unless the build has a DSN (SH-005).
startErrorReporting()

const root = document.getElementById('root')
if (!root) throw new Error('#root is missing from index.html')

createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
