import './style.css'
import { connection } from 'next/server'
export const metadata = {
  title: 'DeployForge · Release console',
  description: 'Review builds, check live traffic and restore retained releases.',
}
export default async function Layout({ children }: { children: React.ReactNode }) {
  await connection()
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  )
}
