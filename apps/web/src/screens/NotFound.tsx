import { Button } from '@extraschool/ui'
import { useNavigate } from 'react-router'

export function NotFound() {
  const navigate = useNavigate()

  return (
    <div className="es-page">
      <header className="es-page__head">
        <h1>That page does not exist</h1>
        <p className="es-page__lede">
          The link may be from an older version of the portal, or it may have a typo in it.
        </p>
      </header>
      <Button variant="primary" size="lg" onClick={() => void navigate('/modules')}>
        Back to Modules
      </Button>
    </div>
  )
}
