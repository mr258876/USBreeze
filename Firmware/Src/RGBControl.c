/*
 * Copyright (c) 2025 mr258876
 * SPDX-License-Identifier: MIT
 */

#include "RGBControl.h"
#include "ParamStorageWarpper.h"
#include "stm32f10x.h"

#include "cmsis_os.h"

volatile uint16_t RGB_WS2812_Buffer[RGB_WS2812_BUFFER_SIZE];
volatile uint8_t RGB_Lamp_Colors[RGB_LAMP_TOTAL_COUNT * RGB_CHANNELS_PER_LAMP];

static const uint16_t RGB_WS2812_NIBBLE_LUT[16][4] = {
    /*0x0*/ {RGB_WS2812_T0H, RGB_WS2812_T0H, RGB_WS2812_T0H, RGB_WS2812_T0H},
    /*0x1*/ {RGB_WS2812_T0H, RGB_WS2812_T0H, RGB_WS2812_T0H, RGB_WS2812_T1H},
    /*0x2*/ {RGB_WS2812_T0H, RGB_WS2812_T0H, RGB_WS2812_T1H, RGB_WS2812_T0H},
    /*0x3*/ {RGB_WS2812_T0H, RGB_WS2812_T0H, RGB_WS2812_T1H, RGB_WS2812_T1H},
    /*0x4*/ {RGB_WS2812_T0H, RGB_WS2812_T1H, RGB_WS2812_T0H, RGB_WS2812_T0H},
    /*0x5*/ {RGB_WS2812_T0H, RGB_WS2812_T1H, RGB_WS2812_T0H, RGB_WS2812_T1H},
    /*0x6*/ {RGB_WS2812_T0H, RGB_WS2812_T1H, RGB_WS2812_T1H, RGB_WS2812_T0H},
    /*0x7*/ {RGB_WS2812_T0H, RGB_WS2812_T1H, RGB_WS2812_T1H, RGB_WS2812_T1H},
    /*0x8*/ {RGB_WS2812_T1H, RGB_WS2812_T0H, RGB_WS2812_T0H, RGB_WS2812_T0H},
    /*0x9*/ {RGB_WS2812_T1H, RGB_WS2812_T0H, RGB_WS2812_T0H, RGB_WS2812_T1H},
    /*0xA*/ {RGB_WS2812_T1H, RGB_WS2812_T0H, RGB_WS2812_T1H, RGB_WS2812_T0H},
    /*0xB*/ {RGB_WS2812_T1H, RGB_WS2812_T0H, RGB_WS2812_T1H, RGB_WS2812_T1H},
    /*0xC*/ {RGB_WS2812_T1H, RGB_WS2812_T1H, RGB_WS2812_T0H, RGB_WS2812_T0H},
    /*0xD*/ {RGB_WS2812_T1H, RGB_WS2812_T1H, RGB_WS2812_T0H, RGB_WS2812_T1H},
    /*0xE*/ {RGB_WS2812_T1H, RGB_WS2812_T1H, RGB_WS2812_T1H, RGB_WS2812_T0H},
    /*0xF*/ {RGB_WS2812_T1H, RGB_WS2812_T1H, RGB_WS2812_T1H, RGB_WS2812_T1H},
};

uint16_t RGB_Hid_Channel_Lamp_Map[RGB_CONTROL_HID_CHANNELS_COUNT][2];
uint16_t RGB_Phy_Channel_Lamp_Map[RGB_CONTROL_PHY_CHANNELS_COUNT][2];

osMessageQDef(RGB_Update_Msg_Queue, 4, uint8_t); // Define message queue
osMessageQId RGB_Update_Msg_Queue;

/* Data send status */
static int RGB_Lamps_To_Update[RGB_CONTROL_PHY_CHANNELS_COUNT];
static int RGB_Lamps_Encoded[RGB_CONTROL_PHY_CHANNELS_COUNT];      // LEDs in send buffer
static int RGB_Encoded_Reset_Bits[RGB_CONTROL_PHY_CHANNELS_COUNT]; // Encoded reset bit count
static int RGB_Update_Busy = 0;                                    // <- only need 1 because all channels updates at the same time

static int RGB_Autonomous_Mode = 1;

static void RGB_Control_Encode_RGB(uint8_t r, uint8_t g, uint8_t b, volatile uint16_t *dst, uint8_t channel_id, uint8_t channel_cnt);
static void RGB_Control_Show_RGB_Blocking_From_Array(void);
static void RGB_Control_Update_RGB_Color_Autonomous(void);

static inline void RGB_Control_Encode_LUT(uint8_t v, volatile uint16_t *dst, uint8_t channel_id, uint8_t channel_cnt)
{
    const uint16_t *hi = RGB_WS2812_NIBBLE_LUT[v >> 4];
    const uint16_t *lo = RGB_WS2812_NIBBLE_LUT[v & 0x0F];

    // avoid volatile + memcpy warnings
    dst[0 * channel_cnt + channel_id] = hi[0];
    dst[1 * channel_cnt + channel_id] = hi[1];
    dst[2 * channel_cnt + channel_id] = hi[2];
    dst[3 * channel_cnt + channel_id] = hi[3];
    dst[4 * channel_cnt + channel_id] = lo[0];
    dst[5 * channel_cnt + channel_id] = lo[1];
    dst[6 * channel_cnt + channel_id] = lo[2];
    dst[7 * channel_cnt + channel_id] = lo[3];
}

static void RGB_Control_Encode_RGB(uint8_t r, uint8_t g, uint8_t b, volatile uint16_t *dst24, uint8_t channel_id, uint8_t channel_cnt)
{
    RGB_Control_Encode_LUT(g, &dst24[0 * channel_cnt + channel_id], channel_id, channel_cnt);  // G
    RGB_Control_Encode_LUT(r, &dst24[8 * channel_cnt + channel_id], channel_id, channel_cnt);  // R
    RGB_Control_Encode_LUT(b, &dst24[16 * channel_cnt + channel_id], channel_id, channel_cnt); // B
}

static inline uint16_t RGB_Phy_Channel_Get_Lamp_Paddings(uint8_t channel)
{
    if (channel >= RGB_CONTROL_PHY_CHANNELS_COUNT)
        return 0;

    return RGB_Phy_Channel_Lamp_Map[channel][0];
}

void RGB_Control_Initialize(void)
{
    /* Default values */
    RGB_Hid_Channel_Lamp_Map[0][0] = 0;
    RGB_Hid_Channel_Lamp_Map[0][1] = 128;
    RGB_Hid_Channel_Lamp_Map[1][0] = 128;
    RGB_Hid_Channel_Lamp_Map[1][1] = 64;
    RGB_Hid_Channel_Lamp_Map[2][0] = 192;
    RGB_Hid_Channel_Lamp_Map[2][1] = 64;

    RGB_Phy_Channel_Lamp_Map[0][0] = 0;
    RGB_Phy_Channel_Lamp_Map[0][1] = 128;
    RGB_Phy_Channel_Lamp_Map[1][0] = 128;
    RGB_Phy_Channel_Lamp_Map[1][1] = 128;
    RGB_Phy_Channel_Lamp_Map[2][0] = 0;
    RGB_Phy_Channel_Lamp_Map[2][1] = 256;

    RGB_Control_Load_Params();
}

void RGB_Control_Save_Settings_Flash(void)
{
    RGB_Control_Save_Params();
}

void RGB_Control_Fill_Half_Buffer(int half_idx)
{
    volatile uint16_t *dst = &RGB_WS2812_Buffer[half_idx * RGB_WS2812_BITS_PER_LED * RGB_CONTROL_PHY_CHANNELS_COUNT];

    for (int i = 0; i < RGB_CONTROL_PHY_CHANNELS_COUNT; i++)
    {
        if (RGB_Lamps_Encoded[i] < RGB_Lamps_To_Update[i])
        {
            const volatile uint8_t *p = &RGB_Lamp_Colors[RGB_Phy_Channel_Get_Lamp_Paddings(i) + RGB_Lamps_Encoded[i] * 3]; // RGBRGB...
            RGB_Control_Encode_RGB(p[0], p[1], p[2], dst, i, RGB_CONTROL_PHY_CHANNELS_COUNT);                              // p[0]=R, p[1]=G, p[2]=B
            RGB_Lamps_Encoded[i]++;
        }
        else
        {
            // A full-zero bit, for reset
            for (int i = 0; i < RGB_WS2812_BITS_PER_LED; i++)
                dst[i] = 0;
            RGB_Encoded_Reset_Bits[i] += RGB_WS2812_BITS_PER_LED;
        }
    }
}

void RGB_Control_WS2812B_Reset(void)
{
    TIM_Cmd(TIM1, DISABLE);
    GPIO_ResetBits(RGB_WS2812_PORT, RGB_WS2812_PIN);
    osDelay(1);
}

static void RGB_Control_Show_RGB_Blocking_From_Array(void)
{
    while (RGB_Update_Busy)
    { /* Wait until last update finish */
        osDelay(1);
    }

    RGB_Update_Busy = 1;
    for (size_t ch = 0; ch < RGB_CONTROL_PHY_CHANNELS_COUNT; ch++)
    {
        RGB_Lamps_To_Update[ch] = RGB_Phy_Channel_Lamp_Map[ch][1];
        RGB_Lamps_Encoded[ch] = 0;
        RGB_Encoded_Reset_Bits[ch] = 0;
    }

    for (size_t i = 0; i < RGB_WS2812_BUFFER_SIZE; i++)
    {
        // Send 2 empty bytes first
        // No preloading since timing issues
        RGB_WS2812_Buffer[i] = 0;
    }

    // Starting sequence
    DMA_ClearFlag(DMA1_FLAG_GL5);
    DMA_SetCurrDataCounter(DMA1_Channel5, RGB_WS2812_BITS_PER_LED * sizeof(uint16_t));
    TIM_SetCompare1(TIM1, RGB_WS2812_Buffer[0]);
    TIM_SetCounter(TIM1, 0);
    TIM_GenerateEvent(TIM1, TIM_EventSource_Update);

    DMA_Cmd(DMA1_Channel5, ENABLE);
    TIM_DMACmd(TIM1, TIM_DMA_Update, ENABLE); // MUST use update & DMA1 CH5 or serious timing issues occurs
    TIM_Cmd(TIM1, ENABLE);

    // wait until all LEDs sent (or scheduled to send) and reached reset slot
    while (1)
    {
        uint8_t data_remains = 0;
        for (size_t i = 0; i < RGB_CONTROL_PHY_CHANNELS_COUNT; i++)
        {
            data_remains |= RGB_Lamps_Encoded[i] < RGB_Lamps_To_Update[i] || RGB_Encoded_Reset_Bits[i] < RGB_WS2812_RESET_CYCLES;
        }
        if (!data_remains)
        {
            break;
        }
        osThreadYield();
    }

    // Wait until the last reset bit sent
    uint32_t isr0 = DMA1->ISR;
    for (;;)
    {
        uint32_t isr1 = DMA1->ISR;
        if ((isr1 ^ isr0) & (DMA_ISR_HTIF5 | DMA_ISR_TCIF5))
            break;
    }

    // Off sequence
    TIM_Cmd(TIM1, DISABLE);
    TIM_DMACmd(TIM1, TIM_DMA_Update, DISABLE);
    DMA_Cmd(DMA1_Channel5, DISABLE);

    RGB_Update_Busy = 0;
}

void RGB_Control_thread(const void *dummy)
{
    osEvent evt;

    RGB_Update_Msg_Queue = osMessageCreate(osMessageQ(RGB_Update_Msg_Queue), NULL); // create msg queue

    RGB_Control_WS2812B_Reset();

    while (1)
    {
        if (RGB_Autonomous_Mode == 0)
        {
            /* Wait for event if controlled by host */
            evt = osMessageGet(RGB_Update_Msg_Queue, osWaitForever);
            if (evt.status == osEventMessage)
            {
            }
        }
        else
        {
            /* Update RGB values */
            osDelay(25);
            RGB_Control_Update_RGB_Color_Autonomous();
        }

        RGB_Control_Show_RGB_Blocking_From_Array();
    }
}

uint8_t RGB_Control_Get_Autonomous_Mode(uint8_t channel) { return RGB_Autonomous_Mode; }
void RGB_Control_Set_Autonomous_Mode(uint8_t channel, int autonomous_on)
{
    RGB_Autonomous_Mode = autonomous_on;
    osMessagePut(RGB_Update_Msg_Queue, 1, 0); // Force refresh once
}

uint8_t RGB_Effect_Rainbow_Phase = 0;
static void hsv2rgb(uint8_t hue, uint8_t sat, uint8_t val, uint8_t *r, uint8_t *g, uint8_t *b);
static void RGB_Control_Update_RGB_Color_Autonomous()
{
    for (int i = 0; i < RGB_LAMP_TOTAL_COUNT; i++)
    {
        uint8_t hue = RGB_Effect_Rainbow_Phase + (i * 255 / RGB_LAMP_TOTAL_COUNT);
        hsv2rgb(hue, 255, 255, RGB_Lamp_Colors + i * 3, RGB_Lamp_Colors + i * 3 + 1, RGB_Lamp_Colors + i * 3 + 2);
    }
}

static void hsv2rgb(uint8_t hue, uint8_t sat, uint8_t val, uint8_t *r, uint8_t *g, uint8_t *b)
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
