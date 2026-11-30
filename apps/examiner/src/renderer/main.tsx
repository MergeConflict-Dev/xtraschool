import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'

import '@extraschool/ui/styles.css'
import './app.css'
import './stage.css'

import { App } from './App'
import { installErrorReporting, reactErrorHandlers } from './report-errors'

// Before the root exists, so an error thrown while mounting is still caught.
installErrorReporting()

const root = document.getElementById('root')
if (!root) throw new Error('#root is missing from index.html')

createRoot(root, reactErrorHandlers).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
