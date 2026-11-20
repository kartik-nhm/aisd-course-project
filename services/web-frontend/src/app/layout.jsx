import Script from 'next/script';
import './globals.css';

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
      <head>
        <Script
          src="https://meet.codequantum.in/external_api.js"
          strategy="beforeInteractive"
        />
      </head>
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
        {children}
      </body>
    </html>
  );
}
