/* 
 * Copyright (c) 2025 mr258876
 * SPDX-License-Identifier: MIT
 */

#include "RGBEffects.h"
#include "RGBControl.h"

static void hsv2rgb(uint8_t hue, uint8_t sat, uint8_t val, volatile uint8_t *r, volatile uint8_t *g, volatile uint8_t *b);
static void RGB_Effects_Rainbow_Update_RGB_Color_Autonomous(void);

void RGB_Effects_Update_RGB_Color_Autonomous()
{
    RGB_Effects_Rainbow_Update_RGB_Color_Autonomous();
}

static uint8_t RGB_Effects_Rainbow_Phase = 0;
static void RGB_Effects_Rainbow_Update_RGB_Color_Autonomous()
{
    RGB_Effects_Rainbow_Phase += 1;
    for (int i = 0; i < RGB_LAMP_TOTAL_COUNT; i++)
    {
        uint8_t hue = RGB_Effects_Rainbow_Phase + (i * 255 / RGB_LAMP_TOTAL_COUNT);
        hsv2rgb(hue, 255, 255, RGB_Lamp_Colors + i * 3, RGB_Lamp_Colors + i * 3 + 1, RGB_Lamp_Colors + i * 3 + 2);
    }
}

static void hsv2rgb(uint8_t hue, uint8_t sat, uint8_t val, volatile uint8_t *r, volatile uint8_t *g, volatile uint8_t *b)
{
    uint8_t region, remainder;
    uint8_t p, q, t;

    if (sat == 0)
    {
        *r = *g = *b = val;
        return;
    }

    region = hue / 43;
    remainder = (hue - (region * 43)) * 6;

    p = (val * (255 - sat)) >> 8;
    q = (val * (255 - ((sat * remainder) >> 8))) >> 8;
    t = (val * (255 - ((sat * (255 - remainder)) >> 8))) >> 8;

    switch (region)
    {
    case 0:
        *r = val;
        *g = t;
        *b = p;
        break;
    case 1:
        *r = q;
        *g = val;
        *b = p;
        break;
    case 2:
        *r = p;
        *g = val;
        *b = t;
        break;
    case 3:
        *r = p;
        *g = q;
        *b = val;
        break;
    case 4:
        *r = t;
        *g = p;
        *b = val;
        break;
    default:
        *r = val;
        *g = p;
        *b = q;
        break;
    }
}
