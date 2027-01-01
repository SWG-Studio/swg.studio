import {KeyRound,LogIn,LogOut,RefreshCw,Server,ShieldCheck} from 'lucide-react'
import {useEffect,useState} from 'react'
import {engines,type WorldAccountState} from './worldServer'
import './worldAccount.css'

export default function WorldAccount({account}:{account:WorldAccountState}){
  const {user,required,error,busy,logout,update}=account
  const [activate,mode]=useState(false)
  useEffect(()=>{if(user)mode(false)},[user])
  if(required===false)return <div className="world-account wa-heading">
    <Server/>Live access is off. Ask the administrator to configure server accounts. Offline editing is available.
  </div>
  return <div className="world-account" aria-busy={busy}>
    {required===undefined?<div className="wa-heading">
      <ShieldCheck/> {busy?'Checking account access…':'Account service unavailable'}
      {!busy&&<button onClick={()=>void update()}><RefreshCw/>Retry</button>}
    </div>:user?<div className="wa-access">
      <div className="wa-heading">
        <ShieldCheck/><strong>{user.username}</strong>
        <span>Signed in until {new Date(user.expires).toLocaleTimeString()}</span>
        <span className="spacer"/>
        <button disabled={busy} onClick={()=>void update()}><RefreshCw/>Refresh access</button>
        <button onClick={()=>logout()}><LogOut/>Sign out</button>
      </div>
      {user.grants.length?<ul aria-label="Assigned servers">
        {user.grants.map(grant=><li key={grant.serverId}>
          <strong>{grant.host}</strong>
          <span>{engines[grant.engine]} · {grant.planet}</span>
          <span>{grant.write?'Read and write':'Read only'}</span>
          <span>Agents {grant.agents?'enabled':'off'}</span>
        </li>)}
      </ul>:<p role="status">No servers assigned. Ask an administrator for access, then refresh.</p>}
    </div>:<form key={String(activate)} onSubmit={event=>{
      event.preventDefault()
      const form=event.currentTarget
      const data=new FormData(form)
      const username=String(data.get('username')).trim()
      const password=String(data.get('password'))
      if(activate&&data.get('confirm')!==password){
        const confirm=form.elements.namedItem('confirm') as HTMLInputElement
        confirm.setCustomValidity('Passwords must match.')
        confirm.reportValidity()
        return
      }
      const code=activate?String(data.get('code')).trim():undefined
      if(activate&&!code)return
      form.reset()
      void update({username,password,code})
    }}>
      <div className="wa-heading"><KeyRound/><strong>{activate?'Activate your account':'World Builder account'}</strong>
        <span>{activate?'Use the one-time code from your administrator and choose a password of 12–128 characters.':'Sign in to pair with your assigned servers.'}</span>
      </div>
      <div className="wa-fields">
        <label>Username<input name="username" autoComplete="username" autoCapitalize="none" spellCheck={false}
          pattern="[a-zA-Z0-9_.\-]{3,32}" title="Use 3 to 32 letters, digits, dots, underscores or hyphens." required disabled={busy}/></label>
        {activate&&<label>Activation code<input name="code" type="password" autoComplete="one-time-code" pattern=".*\S.*" required disabled={busy}/></label>}
        <label>Password<input name="password" type="password" autoComplete={activate?'new-password':'current-password'}
          minLength={12} maxLength={128} required disabled={busy}/></label>
        {activate&&<label>Confirm password<input name="confirm" type="password" autoComplete="new-password"
          onChange={e=>e.currentTarget.setCustomValidity('')} required disabled={busy}/></label>}
        <button className="accent" type="submit" disabled={busy}><LogIn/>{activate?'Activate and sign in':'Sign in'}</button>
        <button type="button" disabled={busy} onClick={()=>mode(!activate)}>{activate?'Back to sign in':'Activate account'}</button>
      </div>
    </form>}
    {error&&<p role="alert">{error}</p>}
  </div>
}
