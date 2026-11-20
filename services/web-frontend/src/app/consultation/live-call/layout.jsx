import Script from 'next/script';
import { JITSI_EXTERNAL_API_URL } from '@/lib/runtime-config';

export const metadata = {
  title: 'Live Telehealth Video Consultation',
  description: 'Encrypted WebRTC consultation room powered by Jitsi Meet',
};

export default function LiveCallLayout({ children }) {
  return (
    <>
      <Script
        src={JITSI_EXTERNAL_API_URL}
        strategy="beforeInteractive"
      />
      {children}
    </>
  );
}
