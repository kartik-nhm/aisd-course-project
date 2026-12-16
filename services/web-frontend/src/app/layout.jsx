import './globals.css';
import { AuthProvider } from '@/lib/auth-context';
import { VacpProvider } from '@/lib/vacp/VacpProvider';
import { CopilotProvider } from '@/lib/copilot-context';
import AgentAnnotatorOverlay from '@/components/AgentAnnotatorOverlay';
import CopilotDrawer from '@/components/CopilotDrawer';
import VacpDebugOverlay from '@/components/VacpDebugOverlay';

export const metadata = {
  title: 'Smart Telehealth Platform',
  description: 'Telemedicine, Clinical AI Scribe, Multilingual Assistant & Regional Pharmacy Alert System',
};

export default function RootLayout({ children }) {
  return (
    <html
      lang="en"
      className="dark"
      style={{ backgroundColor: '#020617', color: '#f8fafc', colorScheme: 'dark' }}
    >
      <body
        className="antialiased bg-slate-950 text-slate-100"
        style={{
          backgroundColor: '#020617',
          color: '#f8fafc',
          fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif',
          margin: 0,
          minHeight: '100vh',
        }}
      >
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
