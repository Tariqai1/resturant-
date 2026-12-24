import React from "react";

interface VegBadgeProps {
  isVeg: boolean;
  className?: string;
}

/**
 * Standard Veg / Non-Veg indicator badge (Indian FSSAI green-square-dot / red-square-dot standard)
 */
export default function VegBadge({ isVeg, className = "" }: VegBadgeProps) {
  return (
    <span role="img"
      className={`${isVeg ? "veg-indicator" : "nonveg-indicator"} ${className}`}
      title={isVeg ? "Vegetarian" : "Non-Vegetarian"}
      aria-label={isVeg ? "Vegetarian" : "Non-Vegetarian"}
    />
  );
}
