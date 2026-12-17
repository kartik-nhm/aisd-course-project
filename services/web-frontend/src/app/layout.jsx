import './globals.css';
import { Bricolage_Grotesque, Public_Sans } from 'next/font/google';
import { AuthProvider } from '@/lib/auth-context';
import { VacpProvider } from '@/lib/vacp/VacpProvider';
import { CopilotProvider } from '@/lib/copilot-context';
import AgentAnnotatorOverlay from '@/components/AgentAnnotatorOverlay';
import CopilotDrawer from '@/components/CopilotDrawer';
import VacpDebugOverlay from '@/components/VacpDebugOverlay';

const heading = Bricolage_Grotesque({
  subsets: ['latin'],
  variable: '--font-heading',
  display: 'swap',
});

const body = Public_Sans({
  subsets: ['latin'],
  variable: '--font-body',
  display: 'swap',
});

export const metadata = {
  title: 'Smart Telehealth Platform',
  description: 'Telemedicine, Clinical AI Scribe, Multilingual Assistant & Regional Pharmacy Alert System',
};

export default function RootLayout({ children }) {
  return (
    <html lang="en" className={`dark ${heading.variable} ${body.variable}`}>
      <body className="antialiased bg-slate-950 text-slate-100 min-h-screen m-0 overflow-x-clip">
        <AuthProvider>
          <VacpProvider>
            <CopilotProvider>
              {children}
              <AgentAnnotatorOverlay />
              <CopilotDrawer />
              <VacpDebugOverlay />
            </CopilotProvider>
          </VacpProvider>
        </AuthProvider>
      </body>
    </html>
  );
}
