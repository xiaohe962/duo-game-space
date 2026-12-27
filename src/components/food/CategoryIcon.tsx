'use client';

import React, { useState, useEffect } from 'react';
import {
  Utensils,
  Cookie,
  Wheat,
  Flame,
  Coffee,
  Gift,
  Soup,
} from 'lucide-react';
import { CATEGORY_META } from '@/lib/food/constants';
import { isValidHttpUrl } from '@/lib/food/filters';
import type { FoodCategory } from '@/lib/food/types';

export function CategoryIcon({
  category,
  className = 'w-5 h-5',
}: {
  category: FoodCategory | null | undefined;
  className?: string;
}) {
  const meta = (category && CATEGORY_META[category]) || CATEGORY_META.default;
  switch (meta.iconKey) {
    case 'cookie':
      return <Cookie className={className} />;
    case 'wheat':
      return <Wheat className={className} />;
    case 'flame':
      return <Flame className={className} />;
    case 'coffee':
      return <Coffee className={className} />;
    case 'gift':
      return <Gift className={className} />;
    case 'soup':
      return <Soup className={className} />;
    default:
      return <Utensils className={className} />;
  }
}

export function DishThumb({
  imageUrl,
  category,
  alt,
  className = 'w-16 h-16 rounded-xl',
  iconClassName = 'w-6 h-6',
}: {
  imageUrl?: string | null;
  category?: FoodCategory | null;
  alt: string;
  className?: string;
  iconClassName?: string;
}) {
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
  }, [imageUrl]);

  const meta = (category && CATEGORY_META[category]) || CATEGORY_META.default;
  const safeSrc = isValidHttpUrl(imageUrl) ? (imageUrl as string).trim() : null;

  if (!safeSrc || failed) {
    return (
      <div
        className={`${className} ${meta.bg} ${meta.text} border ${meta.border} flex items-center justify-center shrink-0 overflow-hidden`}
        aria-label={alt}
      >
        <CategoryIcon category={category} className={iconClassName} />
      </div>
    );
  }

  return (
    <div className={`${className} relative bg-[#EEF3FD] border border-[#CAD4EE]/70 shrink-0 overflow-hidden`}>
      <img
        src={safeSrc}
        alt={alt}
        loading="lazy"
        referrerPolicy="no-referrer"
        onError={() => setFailed(true)}
        className="w-full h-full object-cover block"
      />
    </div>
  );
}
