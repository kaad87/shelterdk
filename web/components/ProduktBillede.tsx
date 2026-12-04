"use client";

import Image from "next/image";
import { ImageOff } from "lucide-react";
import { useState } from "react";
import { brugbartBillede } from "@/lib/affiliate-billede";

/**
 * Produktbillede med reserve, naar feedets billed-URL ikke svarer.
 *
 * Maalt 8. november 2026 pegede 11 af de 362 varer i udgivne guider paa
 * filer backpackerlife har slettet. Alle 11 viste en brudt billedkasse med
 * alt-teksten i, baade paa guidekortene, i sammenligningstabellen og paa
 * produktsiden.
 *
 * image_url kan ikke rettes i databasen: synken skriver den igen hver nat
 * (scripts/sync-affiliate-products.ts), saa en rettet raekke er vaek kl. 03.
 * Det kan heller ikke loeses ved at laane et andet produktfoto. Kun 4 af de
 * 11 findes overhovedet hos en anden butik, og de fire er andre farver
 * (Spork "rockyred" i stedet for BIO). Paa et affiliate-site er billedet et
 * koebssignal, saa et forkert foto er vaerre end ingen foto.
 *
 * Det der KAN rettes er hvilken fil fra samme butik der vises: butikkens egen
 * side har det rigtige billede i og:image, og det gemmes i
 * display_image_url (migration 069, scripts/saet-produktbillede.ts). src er
 * allerede det rigtige her, fordi laesekoden beder om
 * `image_url:visningsbillede`.
 *
 * Reserven er derfor et neutralt felt i samme stoerrelse som billedet, saa
 * opstillingen ikke skrider. Den daekker ogsaa den naeste butik der rydder
 * op i sine filer, uden at nogen skal opdage det foerst.
 */
export function ProduktBillede({
  src,
  alt,
  className,
  sizes,
  priority = false,
  fill = false,
  width,
  height,
}: {
  src: string | null | undefined;
  alt: string;
  className?: string;
  sizes?: string;
  priority?: boolean;
  /** Fylder en foraeldre med position: relative, som next/image fill. */
  fill?: boolean;
  width?: number;
  height?: number;
}) {
  const [fejlet, setFejlet] = useState(false);
  // brugbartBillede frem for en ren trim: en URL med mellemrum er garanteret
  // 404, og uden den her ville vi sende en forespoergsel af sted og foerst
  // vise reserven naar onError kom tilbage — et synligt glimt. Reglen staar
  // ogsaa i synken, men den her fanger de raekker der allerede ligger gemt.
  const url = brugbartBillede(src);

  if (!url || fejlet) {
    return (
      <div
        // Ved fill ligger billedet oven i en relativ foraelder, og reserven
        // skal daekke den samme flade. Ellers arver den billedets egne
        // stoerrelsesklasser.
        className={`flex items-center justify-center bg-primary/5 ${
          fill ? "absolute inset-0" : (className ?? "")
        }`}
        style={fill ? undefined : { width, height }}
        // Navnet staar altid som tekst ved siden af, men et tomt felt uden
        // navn er intet vaerd for en skaermlaeser naar alt-teksten var sat.
        role={alt ? "img" : undefined}
        aria-label={alt || undefined}
        aria-hidden={alt ? undefined : true}
      >
        <ImageOff className="h-1/4 w-1/4 min-h-3 min-w-3 max-h-8 max-w-8 text-primary/25" />
      </div>
    );
  }

  return (
    <Image
      src={url}
      alt={alt}
      {...(fill ? { fill: true } : { width: width!, height: height! })}
      className={className}
      sizes={sizes}
      priority={priority}
      // unoptimized er husets moenster for affiliate-billeder: det springer
      // remotePatterns over, saa de otte butiksvaerter ikke skal staa i
      // next.config.js.
      unoptimized
      onError={() => setFejlet(true)}
    />
  );
}
