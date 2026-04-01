import csv
import requests
import time
from datetime import datetime, timedelta

# --- CONFIG ---
DOMAIN = "https://atlanticcountyinstituteofthelpdesk.freshservice.com"
API_KEY = "VBrhSjBF41BNLXBqlCUd"
auth = (API_KEY, "X")

def parse_date(date_str):
    """Helper to turn ISO string into sortable datetime object."""
    try:
        return datetime.strptime(date_str, "%Y-%m-%dT%H:%M:%SZ")
    except:
        return datetime.min # Send malformed dates to the bottom

def format_date_display(date_str):
    """Formats date for the HTML description."""
    try:
        # Parse UTC time
        dt = datetime.strptime(date_str, "%Y-%m-%dT%H:%M:%SZ")
        
        # Convert to EST (UTC-5)
        # Note: This is a fixed offset for Standard Time. For specific Daylight Savings handling, 
        # a timezone library like pytz would be needed.
        dt_est = dt - timedelta(hours=5)
        
        return dt_est.strftime("%Y-%m-%d - %I:%M %p EST")
    except:
        return date_str

def update_ticket_description(ticket_id, history_text):
    url = f"{DOMAIN}/api/v2/tickets/{ticket_id}"
    payload = {"description": history_text}
    response = requests.put(url, auth=auth, json=payload)
    return response.status_code == 200

def link_student_history():
    input_file = 'final_requested_items_report.csv'
    student_history = {} 
    
    try:
        with open(input_file, mode='r', encoding='utf-8') as infile:
            reader = list(csv.DictReader(infile))
            
            # 1. Group and Clean
            for row in reader:
                # Strip spaces just in case
                sid = row.get('CF_student_id', '').strip()
                if not sid or sid.lower() == 'n/a':
                    continue
                    
                if sid not in student_history:
                    student_history[sid] = []
                
                # Normalize keys to match usage below
                normalized_row = {
                    'Ticket #': row['Parent_Ticket_ID'],
                    'Date Requested': row['Created_At'],
                    'Asset Tag': row.get('CF_asset_tag', ''),
                    'Part': row.get('CF_part', ''),
                    'Issue': row.get('CF_issue', ''),
                    'Description': row.get('CF_brief_description_of_issue', '')
                }
                student_history[sid].append(normalized_row)

    except FileNotFoundError:
        print(f"Error: final_requested_items_report.csv not found.")
        return

    print("Analyzing history groups...")
    

    for sid, records in student_history.items():
        # 2. Sort records by date (Oldest to Newest)
        records.sort(key=lambda x: parse_date(x['Date Requested']))
        
        updated_tickets = set()

        # Iterate through all tickets to update description, even the first one
        for i in range(len(records)):
            current_ticket = records[i]
            current_id = current_ticket['Ticket #']
            
            # Skip if we already updated this ticket in this session
            if current_id in updated_tickets:
                continue

            previous_tickets = records[:i] # All tickets before the current one
            
            # Ensure we don't include the current ticket in its own history (if multiple rows per ticket)
            actual_history = [p for p in previous_tickets if p['Ticket #'] != current_id]

            # Check for duplicate Asset Tag in history and current ticket
            current_asset_tag = current_ticket['Asset Tag']
            duplicate_map = {}

            if current_asset_tag:
                 # Find duplicates in history (already sorted old -> new)
                 matches_in_history = [t for t in actual_history if t['Asset Tag'] == current_asset_tag]
                 
                 # Combine with current ticket (which is the newest)
                 all_matches = matches_in_history + [current_ticket]
                 
                 # If we have more than 1 match total, we have duplicates
                 if len(all_matches) > 1:
                     total_dups = len(all_matches)
                     for idx, match in enumerate(all_matches):
                         dup_num = idx + 1
                         duplicate_map[match['Ticket #']] = f"(Duplicate {dup_num}/{total_dups})"

            print(f"Student {sid}: Updating Ticket #{current_id} with {len(actual_history)} history items...")
            
            # 3. Build HTML
            printable_link = f"https://kerrotech.github.io/scheduleprinting/Index.html?studentId={sid}&type=device&ticketNumber=SR-{current_id}"
            
            duplicate_header = ""
            if current_id in duplicate_map:
                 # Current ticket is always the last one (e.g. 2/2)
                 dup_label = duplicate_map[current_id]
                 # Light red color #ff6666
                 duplicate_header = f"<br><br><span style='color: #ff6666; font-weight: bold; font-size: 18px;'>DUPLICATE TICKET {dup_label}</span>"

            description_html = (
                f"<div style='font-family: sans-serif;'>"
                f"<a href='{printable_link}' style='font-size: 16px; font-weight: bold;'>PRINTABLE SCHEDULE</a>"
                f"{duplicate_header}<br><br>"
                f"<span style='font-size: 18px;'><b>Chromebook History for Student:</b> {sid}</span>"
                f"<hr style='border: 0; border-top: 2px solid #ccc; margin: 10px 0;'>"
            )
            
            if not actual_history:
                description_html += "<br>This student has had no incidents which required a replacement device.<br>"
            else:
                # Add table for history
                description_html += """
                <table style='width: 100%; border-collapse: collapse; margin-top: 10px; border: 3px solid #333;'>
                    <thead>
                        <tr style='background-color: #f0f0f0;'>
                            <th style='border: 2px solid #333; padding: 8px; text-align: left;'>#</th>
                            <th style='border: 2px solid #333; padding: 8px; text-align: left;'>Date</th>
                            <th style='border: 2px solid #333; padding: 8px; text-align: left;'>Ticket</th>
                            <th style='border: 2px solid #333; padding: 8px; text-align: left;'>Asset Tag</th>
                            <th style='border: 2px solid #333; padding: 8px; text-align: left;'>Part</th>
                            <th style='border: 2px solid #333; padding: 8px; text-align: left;'>Issue</th>
                            <th style='border: 2px solid #333; padding: 8px; text-align: left;'>Description</th>
                        </tr>
                    </thead>
                    <tbody>
                """
                
                # Reverse history to show newest at top
                history_reversed = actual_history[::-1]

                for j, prev in enumerate(history_reversed):
                    # Calculate incident number: Total history items - current index (since we are reversed)
                    incident_number = len(history_reversed) - j
                    formatted_date = format_date_display(prev['Date Requested'])
                    
                    # Check if this history item is a duplicate
                    dup_indicator = ""
                    row_style = ""
                    if prev['Ticket #'] in duplicate_map:
                        dup_indicator = f"<br><span style='color: #ff6666; font-weight: bold; font-size: 11px;'>{duplicate_map[prev['Ticket #']]}</span>"
                        row_style = "background-color: #ffe6e6;"

                    ticket_link = f"https://servicedesk.acitech.org/a/tickets/{prev['Ticket #']}?current_tab=details"
                    description_html += f"""
                        <tr style='{row_style}'>
                            <td style='border: 2px solid #333; padding: 8px;'><b>{incident_number}</b></td>
                            <td style='border: 2px solid #333; padding: 8px; color: #555;'>{formatted_date}{dup_indicator}</td>
                            <td style='border: 2px solid #333; padding: 8px;'><a href='{ticket_link}'>#{prev['Ticket #']}</a></td>
                            <td style='border: 2px solid #333; padding: 8px;'>{prev['Asset Tag']}</td>
                            <td style='border: 2px solid #333; padding: 8px;'>{prev['Part']}</td>
                            <td style='border: 2px solid #333; padding: 8px;'>{prev['Issue']}</td>
                            <td style='border: 2px solid #333; padding: 8px;'>{prev['Description']}</td>
                        </tr>
                    """
                
                description_html += """
                    </tbody>
                </table>
                """
            
            description_html += "</div>"

            # 4. Push to API
            if update_ticket_description(current_id, description_html):
                print(f" -> Successfully updated Ticket #{current_id}")
                updated_tickets.add(current_id)
            else:
                print(f" -> Failed to update Ticket #{current_id}")
            
            time.sleep(0.2) 

    print("\nProcess complete.")

if __name__ == "__main__":
    link_student_history()